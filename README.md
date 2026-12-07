# webhook-relay

A small service that sits between webhook senders and the systems that need their events.
It checks that each webhook really comes from the sender, records it once (even when the
sender retries), and forwards it to every destination that wants it, retrying when a
destination is down.

It is built to receive events from
[laravel-saas-api](https://github.com/bbubertech/laravel-saas-api), which signs its
webhooks with HMAC-SHA256, but any sender that signs the same way works.

Work in progress. The roadmap below tracks what is done.

## Stack

- Node.js 22, TypeScript (strict), Fastify 5, Zod
- PostgreSQL through Drizzle ORM; tests run against PGlite, an in-memory Postgres
- BullMQ on Redis for delivery jobs
- Vitest, ESLint and Prettier on GitHub Actions

## Running locally

```bash
cp .env.example .env
npm install
npm run dev
```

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

## Roadmap

- [x] Project setup, config, health check, CI
- [x] Signature check and idempotent ingest
- [x] Destinations, fan-out and delivery retries on a queue
- [x] Admin API
- [x] Status page
- [ ] Docker and documentation
