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

## Roadmap

- [x] Project setup, config, health check, CI
- [x] Signature check and idempotent ingest
- [ ] Destinations, fan-out and delivery retries on a queue
- [ ] Admin API
- [ ] Status page
- [ ] Docker and documentation
