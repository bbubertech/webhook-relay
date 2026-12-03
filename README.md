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
- Vitest, ESLint and Prettier on GitHub Actions

## Running locally

```bash
cp .env.example .env
npm install
npm run dev
```

## Roadmap

- [x] Project setup, config, health check, CI
- [ ] Signature check and idempotent ingest
- [ ] Destinations, fan-out and delivery retries on a queue
- [ ] Admin API
- [ ] Status page
- [ ] Docker and documentation
