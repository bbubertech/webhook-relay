import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { deliveries, events, sources } from '../src/db/schema.js'
import { deliver } from '../src/delivery/deliver.js'
import { fanOut } from '../src/delivery/fanout.js'
import { MemoryDeliveryQueue } from '../src/delivery/queue.js'
import { testConfig, testDb } from './support/db.js'
import { createDestination, createEvent, createSource } from './support/sources.js'

let ctx: Awaited<ReturnType<typeof testDb>>
let app: FastifyInstance
const queue = new MemoryDeliveryQueue()
const auth = { authorization: `Bearer ${testConfig.ADMIN_TOKEN}` }

beforeAll(async () => {
  ctx = await testDb()
  app = buildApp({ config: testConfig, db: ctx.db, queue })
})
afterAll(async () => {
  await app.close()
  await ctx.close()
})
beforeEach(async () => {
  await ctx.db.delete(sources)
  queue.jobs.length = 0
})

describe('authentication', () => {
  it('turns away requests without the token', async () => {
    const none = await app.inject({ method: 'GET', url: '/api/sources' })
    const wrong = await app.inject({
      method: 'GET',
      url: '/api/sources',
      headers: { authorization: 'Bearer nope' },
    })

    expect(none.statusCode).toBe(401)
    expect(wrong.statusCode).toBe(401)
    expect(none.headers['www-authenticate']).toBe('Bearer')
  })

  it('leaves ingest open', async () => {
    const res = await app.inject({ method: 'POST', url: '/ingest/nobody', payload: {} })
    expect(res.statusCode).toBe(404)
  })
})

describe('sources', () => {
  it('shows the secret on create and never in the list', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/sources',
      headers: auth,
      payload: { slug: 'billing', name: 'Billing API' },
    })
    const list = await app.inject({ method: 'GET', url: '/api/sources', headers: auth })

    expect(created.statusCode).toBe(201)
    expect(created.json().secret).toMatch(/^whsec_[\w-]{32}$/)
    expect(list.json()).toEqual([expect.not.objectContaining({ secret: expect.anything() })])
  })

  it('refuses a slug that is taken', async () => {
    await createSource(ctx.db, 'billing')
    const res = await app.inject({
      method: 'POST',
      url: '/api/sources',
      headers: auth,
      payload: { slug: 'billing', name: 'Again' },
    })
    expect(res.statusCode).toBe(409)
  })

  it('rotates the secret', async () => {
    const source = await createSource(ctx.db)
    const res = await app.inject({
      method: 'POST',
      url: `/api/sources/${source.id}/rotate-secret`,
      headers: auth,
    })
    expect(res.json().secret).not.toBe(source.secret)
  })

  it('explains what is wrong with a bad body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sources',
      headers: auth,
      payload: { slug: 'Bad Slug' },
    })

    expect(res.statusCode).toBe(422)
    expect(res.json().issues.map((i: { path: string }) => i.path)).toEqual(['slug', 'name'])
  })
})

describe('destinations', () => {
  it('creates one with an https URL', async () => {
    const source = await createSource(ctx.db)
    const res = await app.inject({
      method: 'POST',
      url: '/api/destinations',
      headers: auth,
      payload: {
        sourceId: source.id,
        name: 'CRM',
        url: 'https://crm.example.com/in',
        eventTypes: ['invoice.paid'],
      },
    })

    expect(res.statusCode).toBe(201)
    expect(res.json()).toMatchObject({ name: 'CRM', active: true, eventTypes: ['invoice.paid'] })
    expect(res.json().secret).toMatch(/^dest_/)
  })

  it('refuses URLs that point inside the network', async () => {
    const source = await createSource(ctx.db)
    const res = await app.inject({
      method: 'POST',
      url: '/api/destinations',
      headers: auth,
      payload: { sourceId: source.id, name: 'Metadata', url: 'https://169.254.169.254/' },
    })

    expect(res.statusCode).toBe(422)
    expect(res.json().issues[0]).toEqual({
      path: 'url',
      message: 'URL must not point to a private address',
    })
  })

  it('can be paused', async () => {
    const source = await createSource(ctx.db)
    const destination = await createDestination(ctx.db, source.id)

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/destinations/${destination.id}`,
      headers: auth,
      payload: { active: false },
    })

    expect(res.json()).toMatchObject({ active: false })
    expect(res.json()).not.toHaveProperty('secret')
  })
})

describe('events', () => {
  it('pages newest first with a cursor', async () => {
    const source = await createSource(ctx.db)
    // Explicit, distinct times: back-to-back inserts can share a clock tick, and then
    // the order between them is decided by their random ids.
    await ctx.db.insert(events).values(
      [1, 2, 3, 4, 5].map((i) => ({
        sourceId: source.id,
        externalId: `evt_${i}`,
        type: 'invoice.paid',
        payload: {},
        receivedAt: new Date(Date.UTC(2026, 2, 1, 10, 0, i)),
      })),
    )

    const first = await app.inject({ method: 'GET', url: '/api/events?limit=3', headers: auth })
    const second = await app.inject({
      method: 'GET',
      url: `/api/events?limit=3&before=${encodeURIComponent(first.json().next)}`,
      headers: auth,
    })

    expect(first.json().data.map((e: { externalId: string }) => e.externalId)).toEqual([
      'evt_5',
      'evt_4',
      'evt_3',
    ])
    expect(second.json().data.map((e: { externalId: string }) => e.externalId)).toEqual([
      'evt_2',
      'evt_1',
    ])
    expect(second.json().next).toBeNull()
  })

  it('never skips events that arrived in the same instant', async () => {
    const source = await createSource(ctx.db)
    const at = new Date('2026-03-01T10:00:00.000Z')
    await ctx.db.insert(events).values(
      [1, 2, 3, 4, 5].map((i) => ({
        sourceId: source.id,
        externalId: `same_${i}`,
        type: 't',
        payload: {},
        receivedAt: at,
      })),
    )

    const seen: string[] = []
    let next: string | null = null
    do {
      const res = await app.inject({
        method: 'GET',
        url: `/api/events?limit=2${next ? `&before=${next}` : ''}`,
        headers: auth,
      })
      const body = res.json() as { data: { externalId: string }[]; next: string | null }
      seen.push(...body.data.map((e) => e.externalId))
      next = body.next
    } while (next)

    expect(seen.sort()).toEqual(['same_1', 'same_2', 'same_3', 'same_4', 'same_5'])
  })

  it('refuses a cursor it did not make', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/events?before=nonsense',
      headers: auth,
    })
    expect(res.statusCode).toBe(422)
  })

  it('shows an event with its deliveries', async () => {
    const source = await createSource(ctx.db)
    await createDestination(ctx.db, source.id, { name: 'crm' })
    const event = await createEvent(ctx.db, source.id)
    await fanOut(ctx.db, queue, event.id)

    const res = await app.inject({ method: 'GET', url: `/api/events/${event.id}`, headers: auth })

    expect(res.json()).toMatchObject({
      externalId: 'evt_1',
      deliveries: [{ destination: 'crm', status: 'pending' }],
    })
  })
})

describe('retrying a delivery', () => {
  async function deadDelivery() {
    const source = await createSource(ctx.db)
    await createDestination(ctx.db, source.id)
    const event = await createEvent(ctx.db, source.id)
    const [id] = await fanOut(ctx.db, queue, event.id)
    await deliver(ctx.db, id!, { fetch: async () => new Response('', { status: 404 }) })
    queue.jobs.length = 0
    return id!
  }

  it('puts a dead delivery back on the queue with a fresh budget', async () => {
    const id = await deadDelivery()

    const res = await app.inject({
      method: 'POST',
      url: `/api/deliveries/${id}/retry`,
      headers: auth,
    })

    expect(res.statusCode).toBe(202)
    expect(res.json()).toMatchObject({ status: 'pending', attempts: 0 })
    expect(queue.jobs).toEqual([{ deliveryId: id, delayMs: 0 }])
  })

  it('refuses to retry a delivery that already succeeded', async () => {
    const id = await deadDelivery()
    await ctx.db.update(deliveries).set({ status: 'succeeded' })

    const res = await app.inject({
      method: 'POST',
      url: `/api/deliveries/${id}/retry`,
      headers: auth,
    })

    expect(res.statusCode).toBe(409)
    expect(res.json()).toEqual({ error: 'not_retryable', status: 'succeeded' })
  })

  it('lists dead deliveries', async () => {
    await deadDelivery()
    const res = await app.inject({
      method: 'GET',
      url: '/api/deliveries?status=dead',
      headers: auth,
    })
    expect(res.json()).toHaveLength(1)
  })
})

describe('stats', () => {
  it('returns the status page numbers as JSON with traffic per source', async () => {
    const source = await createSource(ctx.db, 'billing')
    await createSource(ctx.db, 'quiet')
    await createDestination(ctx.db, source.id, { name: 'crm' })
    await fanOut(ctx.db, queue, (await createEvent(ctx.db, source.id, 'evt_1')).id)
    await fanOut(ctx.db, queue, (await createEvent(ctx.db, source.id, 'evt_2')).id)

    const res = await app.inject({ method: 'GET', url: '/api/stats', headers: auth })

    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.totals).toMatchObject({ received: 2 })
    expect(
      body.sources.map((s: { slug: string; received: number }) => [s.slug, s.received]),
    ).toEqual([
      ['billing', 2],
      ['quiet', 0],
    ])
    expect(body.destinations[0]).toMatchObject({ name: 'crm', source: 'billing' })
    expect(body.destinations[0].hours).toHaveLength(24)
    expect(body.destinations[0]).not.toHaveProperty('secret')
  })

  it('needs the token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/stats' })).statusCode).toBe(401)
  })
})
