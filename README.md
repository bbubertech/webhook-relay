# webhook-relay

A small service that sits between webhook senders and the systems that need their events.
It checks that each webhook really comes from the sender, records it once (even when the
sender retries), and forwards it to every destination that wants it, retrying when a
destination is down.

It is built to receive events from
[laravel-saas-api](https://github.com/bbubertech/laravel-saas-api), which signs its
webhooks with HMAC-SHA256, but any sender that signs the same way works.

```mermaid
flowchart LR
    S[Sender] -- "signed POST" --> A[API]
    A -- "event, once" --> P[(Postgres)]
    A -- "delivery ids" --> R[(Redis)]
    R --> W1[Worker]
    R --> W2[Worker]
    W1 -- "claim, then record outcome" --> P
    W2 --> P
    W1 -- "re-signed POST" --> D1[Destination]
    W2 --> D2[Destination]
```

The API only verifies and stores, so it answers the sender in milliseconds even when
every destination is down. Workers do the slow part and can be scaled on their own.

## Stack

- Node.js 22, TypeScript (strict), Fastify 5, Zod
- PostgreSQL through Drizzle ORM; tests run against PGlite, an in-memory Postgres
- BullMQ on Redis for delivery jobs
- Vitest, ESLint and Prettier on GitHub Actions
- Docker image shared by the API, the worker and migrations

## Running it

With Docker:

```bash
cp .env.example .env
export ADMIN_TOKEN=$(openssl rand -base64 36)
echo "ADMIN_TOKEN=$ADMIN_TOKEN" >> .env
docker compose up --build
```

This starts Postgres, Redis, a one-off migration, the API on port 3000 and two
workers. Without Docker, point `DATABASE_URL` and `REDIS_URL` at your own services and
run `npm run dev:migrate`, `npm run dev` and `npm run dev:worker`.

Then create a source and a destination:

```bash
curl -s localhost:3000/api/sources -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"slug":"billing","name":"Billing API"}'
# { "id": "...", "secret": "whsec_..." }   <- give this secret to the sender

curl -s localhost:3000/api/destinations -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"sourceId":"...","name":"CRM","url":"https://crm.example.com/hooks","eventTypes":["invoice.paid"]}'
```

In laravel-saas-api, register `https://<relay>/ingest/billing` as a webhook endpoint
with that secret. Nothing else changes on the sender's side.

## Receiving a webhook

```
POST /ingest/{source}
X-Webhook-Id:        evt_01J...           (or "id" in the body)
X-Webhook-Event:     invoice.paid         (or "event" in the body)
X-Webhook-Timestamp: 1760000000
X-Webhook-Signature: sha256=<hex HMAC of "{timestamp}.{raw body}">
```

| Answer | Meaning                                                 |
| ------ | ------------------------------------------------------- |
| `202`  | New event, stored                                       |
| `200`  | Already received this id from this source; nothing done |
| `401`  | Signature missing, wrong, or older than five minutes    |
| `404`  | No source with that slug                                |

The signature is checked against the body exactly as it arrived, before any JSON parsing.

## Forwarding

Every stored event becomes one delivery per destination that wants it (all events, or a
list of event types). A separate worker process sends them:

- The payload is re-signed with the destination's own secret, in the same format.
- 2xx is success. 5xx, 408, 409, 425, 429 and network errors are retried with
  exponential backoff and full jitter, up to 8 attempts by default; `Retry-After` is
  respected. Any other 4xx stops at once, since waiting will not change the answer.
- Deliveries that run out of attempts are marked `dead` with the last error kept.

Postgres holds the state of every delivery; Redis only wakes the workers. Before
sending, a worker claims the row with a short lease, so a duplicate job or a second
worker cannot send the same delivery twice, and a crash mid-request only delays it.
A sweep every minute re-queues anything that is due but has no job.

```bash
npm run dev          # HTTP API
npm run dev:worker   # delivery worker
```

## Admin API

Everything under `/api` needs `Authorization: Bearer $ADMIN_TOKEN`.

| Method        | Path                             |                                           |
| ------------- | -------------------------------- | ----------------------------------------- |
| GET, POST     | `/api/sources`                   | Secrets are returned once, on create      |
| POST          | `/api/sources/:id/rotate-secret` |                                           |
| DELETE        | `/api/sources/:id`               |                                           |
| GET, POST     | `/api/destinations`              | `?source=` to filter                      |
| PATCH, DELETE | `/api/destinations/:id`          | Pause with `{"active": false}`            |
| GET           | `/api/events`                    | Newest first, `?before=` cursor, `?type=` |
| GET           | `/api/events/:id`                | With its deliveries                       |
| GET           | `/api/stats`                     | Last 24 hours per source and destination  |
| GET           | `/api/deliveries`                | `?status=dead` for the ones that gave up  |
| POST          | `/api/deliveries/:id/retry`      | Starts over with a fresh attempt budget   |

Destination URLs must be https and may not name localhost, private ranges or cloud
metadata addresses. This is checked on the hostname as written; for full SSRF
protection, also limit the worker's outbound network.

## Status page

`GET /status` is a plain HTML page for people on call. It opens in a browser with
HTTP Basic auth: any user name, the admin token as the password.

![Status page with five destinations and a list of failed deliveries](docs/status.png)

Each destination gets a strip of 24 hourly cells. A cell takes the colour of the worst
thing that happened in that hour, so one delivery that gave up is never hidden by a
thousand that went through. The screenshot is rendered from made-up traffic by
`npx tsx scripts/demo-status.ts`.

## Configuration

All settings come from the environment and are checked at start-up; see
[.env.example](.env.example).

| Variable                      | Default                  |                                                                          |
| ----------------------------- | ------------------------ | ------------------------------------------------------------------------ |
| `DATABASE_URL`                | local Postgres           |                                                                          |
| `REDIS_URL`                   | `redis://localhost:6379` |                                                                          |
| `ADMIN_TOKEN`                 | none                     | At least 32 characters. Without it the admin API and status page are off |
| `SIGNATURE_TOLERANCE_SECONDS` | `300`                    | How old a signed timestamp may be                                        |
| `DELIVERY_MAX_ATTEMPTS`       | `8`                      | Per delivery, before it is marked dead                                   |
| `DELIVERY_TIMEOUT_MS`         | `10000`                  | Per request to a destination                                             |
| `WORKER_CONCURRENCY`          | `10`                     | Requests in flight per worker process                                    |
| `ALLOW_HTTP_DESTINATIONS`     | `false`                  | For local testing only                                                   |

## Tests

```bash
npm test          # unit and HTTP tests on PGlite, no services needed
npm run test:e2e  # the full path on real Postgres and Redis
```

The end-to-end test sends a signed webhook to the API, lets a BullMQ worker forward it
to a local receiver that fails once, and checks that the second attempt arrives with a
valid signature. CI runs it against service containers, and also builds the Docker
image.

## Decisions

- **Postgres is the source of truth, Redis is not.** Losing Redis delays deliveries
  by up to a minute; it never loses them.
- **At-least-once, never twice at the same time.** A receiver can still see the same
  event again after a timeout it did not answer in time, so it should de-duplicate on
  `X-Webhook-Id`, which stays the sender's original id through every hop.
- **Raw-body signatures.** JSON is parsed only after the signature passes, from the
  exact bytes that were signed.
- **Secrets are per hop.** Destinations never see the sender's secret, and rotating
  one does not touch the others.

## License

MIT
