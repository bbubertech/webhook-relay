import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deliveries, destinations, events } from '../src/db/schema.js'
import { deliver, dueDeliveries } from '../src/delivery/deliver.js'
import { fanOut } from '../src/delivery/fanout.js'
import { MemoryDeliveryQueue } from '../src/delivery/queue.js'
import { sign } from '../src/signature.js'
import { testDb } from './support/db.js'
import { createDestination, createEvent, createSource } from './support/sources.js'

let ctx: Awaited<ReturnType<typeof testDb>>
let sourceId: string

beforeAll(async () => {
  ctx = await testDb()
  sourceId = (await createSource(ctx.db)).id
})
afterAll(() => ctx.close())
beforeEach(async () => {
  await ctx.db.delete(events)
  await ctx.db.delete(destinations)
})

const at = (iso: string) => () => new Date(iso)
const reply = (status: number, headers: Record<string, string> = {}, body = '') =>
  vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(body, { status, headers }),
  )

async function oneDelivery() {
  await createDestination(ctx.db, sourceId)
  const event = await createEvent(ctx.db, sourceId)
  const [id] = await fanOut(ctx.db, new MemoryDeliveryQueue(), event.id)
  return id!
}

async function row(id: string) {
  const [r] = await ctx.db.select().from(deliveries).where(eq(deliveries.id, id))
  return r!
}

describe('fanOut', () => {
  it('creates a delivery for each active destination that wants the event', async () => {
    await createDestination(ctx.db, sourceId, { name: 'all' })
    await createDestination(ctx.db, sourceId, { name: 'invoices', eventTypes: ['invoice.paid'] })
    await createDestination(ctx.db, sourceId, { name: 'users', eventTypes: ['user.created'] })
    await createDestination(ctx.db, sourceId, { name: 'off', active: false })
    const event = await createEvent(ctx.db, sourceId)
    const queue = new MemoryDeliveryQueue()

    const ids = await fanOut(ctx.db, queue, event.id)

    expect(ids).toHaveLength(2)
    expect(queue.jobs.map((j) => j.deliveryId).sort()).toEqual([...ids].sort())
  })

  it('does not queue anything twice for the same event', async () => {
    await createDestination(ctx.db, sourceId)
    const event = await createEvent(ctx.db, sourceId)
    const queue = new MemoryDeliveryQueue()

    await fanOut(ctx.db, queue, event.id)
    await fanOut(ctx.db, queue, event.id)

    expect(queue.jobs).toHaveLength(1)
  })
})

describe('deliver', () => {
  it('posts a payload signed with the destination secret', async () => {
    const id = await oneDelivery()
    const fetch = reply(200)

    const outcome = await deliver(ctx.db, id, { fetch, now: at('2030-03-01T10:00:00Z') })

    expect(outcome).toEqual({ kind: 'succeeded', status: 200 })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://crm.example.test/hooks')
    const headers = init!.headers as Record<string, string>
    const ts = Number(headers['x-webhook-timestamp'])
    expect(headers['x-webhook-signature']).toBe(sign('dest_secret', ts, init!.body as string))
    expect(JSON.parse(init!.body as string)).toMatchObject({
      id: 'evt_1',
      event: 'invoice.paid',
      data: { amount: 4900 },
    })
    expect(await row(id)).toMatchObject({ status: 'succeeded', attempts: 1, lastStatusCode: 200 })
  })

  it('schedules a retry on a server error and keeps the reason', async () => {
    const id = await oneDelivery()

    const outcome = await deliver(ctx.db, id, {
      fetch: reply(503, {}, 'maintenance'),
      now: at('2030-03-01T10:00:00Z'),
      random: () => 0.5,
    })

    expect(outcome).toEqual({ kind: 'retry', inMs: 5_000, reason: 'HTTP 503: maintenance' })
    const r = await row(id)
    expect(r).toMatchObject({ status: 'retrying', attempts: 1, lastStatusCode: 503 })
    expect(r.nextAttemptAt.toISOString()).toBe('2030-03-01T10:00:05.000Z')
  })

  it('waits at least as long as Retry-After asks', async () => {
    const id = await oneDelivery()

    const outcome = await deliver(ctx.db, id, {
      fetch: reply(429, { 'retry-after': '120' }),
      now: at('2030-03-01T10:00:00Z'),
      random: () => 0,
    })

    expect(outcome).toMatchObject({ kind: 'retry', inMs: 120_000 })
  })

  it('gives up straight away on a client error that waiting will not fix', async () => {
    const id = await oneDelivery()

    const outcome = await deliver(ctx.db, id, {
      fetch: reply(410),
      now: at('2030-03-01T10:00:00Z'),
    })

    expect(outcome).toEqual({ kind: 'dead', reason: 'HTTP 410' })
    expect(await row(id)).toMatchObject({ status: 'dead', lastStatusCode: 410 })
  })

  it('moves to dead after the last allowed attempt', async () => {
    const id = await oneDelivery()
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    let clock = Date.parse('2030-03-01T10:00:00Z')

    const outcomes = []
    for (let i = 0; i < 3; i++) {
      outcomes.push(
        await deliver(ctx.db, id, { fetch, maxAttempts: 3, now: () => new Date(clock) }),
      )
      clock += 24 * 60 * 60_000
    }

    expect(outcomes.map((o) => o.kind)).toEqual(['retry', 'retry', 'dead'])
    expect(await row(id)).toMatchObject({ status: 'dead', attempts: 3 })
    expect((await row(id)).lastError).toContain('gave up after 3 attempts')
  })

  it('does nothing for a delivery that is not due yet', async () => {
    const id = await oneDelivery()
    const now = at('2030-03-01T10:00:00Z')
    await deliver(ctx.db, id, { fetch: reply(500), now, random: () => 0.9 })
    const fetch = reply(200)

    const outcome = await deliver(ctx.db, id, { fetch, now })

    expect(outcome).toEqual({ kind: 'skipped' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('lets only one of two concurrent workers send', async () => {
    const id = await oneDelivery()
    const fetch = reply(200)
    const now = at('2030-03-01T10:00:00Z')

    const results = await Promise.all([
      deliver(ctx.db, id, { fetch, now }),
      deliver(ctx.db, id, { fetch, now }),
    ])

    expect(results.map((r) => r.kind).sort()).toEqual(['skipped', 'succeeded'])
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('dueDeliveries', () => {
  it('lists pending and retrying deliveries whose time has come', async () => {
    const id = await oneDelivery()
    await deliver(ctx.db, id, {
      fetch: reply(500),
      now: at('2030-03-01T10:00:00Z'),
      random: () => 0.5,
    })

    expect(await dueDeliveries(ctx.db, new Date('2030-03-01T10:00:01Z'))).toEqual([])
    expect(await dueDeliveries(ctx.db, new Date('2030-03-01T10:00:06Z'))).toEqual([id])
  })
})
