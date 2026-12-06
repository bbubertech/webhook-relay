import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { events } from '../src/db/schema.js'
import { MemoryDeliveryQueue } from '../src/delivery/queue.js'
import { testConfig, testDb } from './support/db.js'
import { createDestination, createSource, signedHeaders } from './support/sources.js'

describe('POST /ingest/:source', () => {
  let ctx: Awaited<ReturnType<typeof testDb>>
  let app: FastifyInstance
  const queue = new MemoryDeliveryQueue()

  beforeAll(async () => {
    ctx = await testDb()
    const source = await createSource(ctx.db)
    await createDestination(ctx.db, source.id)
    app = buildApp({ config: testConfig, db: ctx.db, queue })
  })
  afterAll(async () => {
    await app.close()
    await ctx.close()
  })
  beforeEach(async () => {
    await ctx.db.delete(events)
    queue.jobs.length = 0
  })

  const body = JSON.stringify({ id: 'evt_1', event: 'invoice.paid', data: { amount: 4900 } })

  it('stores a correctly signed webhook and queues its delivery', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/billing',
      headers: signedHeaders('whsec_test', body, 'evt_1'),
      payload: body,
    })

    expect(res.statusCode).toBe(202)
    expect(res.json()).toMatchObject({ duplicate: false })
    const rows = await ctx.db.select().from(events)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ externalId: 'evt_1', type: 'invoice.paid' })
    expect(rows[0]!.headers).not.toHaveProperty('x-webhook-signature')
    expect(queue.jobs).toHaveLength(1)
  })

  it('treats a retry of the same webhook as a duplicate', async () => {
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/ingest/billing',
        headers: signedHeaders('whsec_test', body, 'evt_1'),
        payload: body,
      })

    const first = await send()
    const second = await send()

    expect(second.statusCode).toBe(200)
    expect(second.json()).toEqual({ id: first.json().id, duplicate: true })
    expect(await ctx.db.select().from(events)).toHaveLength(1)
    expect(queue.jobs).toHaveLength(1)
  })

  it('verifies against the raw body, not re-serialised JSON', async () => {
    const spaced = '{ "id": "evt_2",  "event": "invoice.paid" }'
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/billing',
      headers: signedHeaders('whsec_test', spaced, 'evt_2'),
      payload: spaced,
    })

    expect(res.statusCode).toBe(202)
  })

  it('rejects a bad signature without storing anything', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/billing',
      headers: signedHeaders('wrong-secret', body, 'evt_1'),
      payload: body,
    })

    expect(res.statusCode).toBe(401)
    expect(res.json()).toEqual({ error: 'invalid_signature', reason: 'mismatch' })
    expect(await ctx.db.select().from(events)).toHaveLength(0)
  })

  it('rejects an old timestamp', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/billing',
      headers: signedHeaders('whsec_test', body, 'evt_1', Date.now() - 10 * 60_000),
      payload: body,
    })

    expect(res.json()).toMatchObject({ reason: 'stale' })
  })

  it('answers 404 for an unknown source', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/nobody',
      headers: signedHeaders('whsec_test', body, 'evt_1'),
      payload: body,
    })

    expect(res.statusCode).toBe(404)
  })

  it('needs a webhook id from the header or the body', async () => {
    const anonymous = JSON.stringify({ event: 'ping' })
    const headers: Record<string, string> = signedHeaders('whsec_test', anonymous, 'x')
    delete headers['x-webhook-id']

    const res = await app.inject({
      method: 'POST',
      url: '/ingest/billing',
      headers,
      payload: anonymous,
    })

    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error: 'missing_webhook_id' })
  })
})
