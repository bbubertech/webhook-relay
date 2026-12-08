import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Worker } from 'bullmq'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { Redis } from 'ioredis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { connect, runMigrations, type Db } from '../src/db/index.js'
import { deliveries, destinations, sources } from '../src/db/schema.js'
import { deliver } from '../src/delivery/deliver.js'
import { BullDeliveryQueue, startBullWorker } from '../src/delivery/queue.js'
import { sign, verify } from '../src/signature.js'

/**
 * The whole path with real infrastructure: a signed webhook comes in over HTTP, is
 * stored in Postgres, queued in Redis, picked up by a BullMQ worker and posted to a
 * receiver that checks the new signature.
 */
const config = loadConfig({
  ...process.env,
  LOG_LEVEL: 'silent',
  ADMIN_TOKEN: 'e2e-admin-token-long-enough-for-config',
  ALLOW_HTTP_DESTINATIONS: 'true',
})
const connection = { url: config.REDIS_URL, maxRetriesPerRequest: null }

let db: Db
let closeDb: () => Promise<void>
let queue: BullDeliveryQueue
let worker: Worker
let app: FastifyInstance
let receiver: Server
let receiverUrl: string
let statuses: number[] = []
const received: { headers: IncomingMessage['headers']; body: string }[] = []

beforeAll(async () => {
  const redis = new Redis(config.REDIS_URL)
  await redis.flushdb()
  redis.disconnect()
  await runMigrations(config.DATABASE_URL)
  ;({ db, close: closeDb } = connect(config.DATABASE_URL))
  await db.delete(sources)

  receiver = createServer((req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => (body += c.toString()))
    req.on('end', () => {
      received.push({ headers: req.headers, body })
      res.statusCode = statuses.shift() ?? 200
      res.end()
    })
  })
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve))
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`

  queue = new BullDeliveryQueue(connection)
  worker = startBullWorker(
    connection,
    async (id) => {
      // Tiny backoff so the retry happens within the test.
      const outcome = await deliver(db, id, { random: () => 0.0001 })
      if (outcome.kind === 'retry') await queue.enqueue(id, outcome.inMs)
    },
    2,
  )
  app = buildApp({ config, db, queue })
  await app.ready()
})

afterAll(async () => {
  await app?.close()
  await worker?.close()
  await queue?.close()
  await closeDb?.()
  receiver?.close()
})

async function until<T>(check: () => Promise<T | undefined>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 100))
  }
}

describe('relay end to end', () => {
  it('receives, stores, queues and forwards a webhook, retrying once', async () => {
    const auth = { authorization: `Bearer ${config.ADMIN_TOKEN}` }
    const source = (
      await app.inject({
        method: 'POST',
        url: '/api/sources',
        headers: auth,
        payload: { slug: 'billing', name: 'Billing' },
      })
    ).json()
    // The receiver listens on 127.0.0.1, which the admin API rightly refuses as a
    // destination, so this one row is written straight to the database.
    const [destination] = await db
      .insert(destinations)
      .values({
        sourceId: source.id,
        name: 'receiver',
        url: receiverUrl,
        secret: 'dest_e2e_secret',
      })
      .returning()
    if (!destination) throw new Error('destination was not created')

    statuses = [503]
    const body = JSON.stringify({ id: 'evt_e2e', event: 'invoice.paid', data: { amount: 4900 } })
    const ts = Math.floor(Date.now() / 1000)
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/billing',
      headers: {
        'content-type': 'application/json',
        'x-webhook-id': 'evt_e2e',
        'x-webhook-event': 'invoice.paid',
        'x-webhook-timestamp': String(ts),
        'x-webhook-signature': sign(source.secret, ts, body),
      },
      payload: body,
    })
    expect(res.statusCode).toBe(202)

    const done = await until(async () => {
      const [row] = await db
        .select()
        .from(deliveries)
        .where(eq(deliveries.destinationId, destination.id))
      return row?.status === 'succeeded' ? row : undefined
    })

    expect(done.attempts).toBe(2)
    expect(received).toHaveLength(2)
    const last = received.at(-1)!
    expect(
      verify({
        secret: destination.secret,
        body: last.body,
        signature: last.headers['x-webhook-signature'] as string,
        timestamp: last.headers['x-webhook-timestamp'] as string,
      }),
    ).toEqual({ ok: true })
    // The relay wraps the original payload: { id, event, received_at, data: <payload> }.
    expect(JSON.parse(last.body)).toMatchObject({
      id: 'evt_e2e',
      event: 'invoice.paid',
      data: { data: { amount: 4900 } },
    })
  })
})
