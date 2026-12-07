import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { deliveries } from '../src/db/schema.js'
import { fanOut } from '../src/delivery/fanout.js'
import { MemoryDeliveryQueue } from '../src/delivery/queue.js'
import { renderStatus } from '../src/status/page.js'
import { loadStatus } from '../src/status/queries.js'
import { testConfig, testDb } from './support/db.js'
import { createDestination, createEvent, createSource } from './support/sources.js'

let ctx: Awaited<ReturnType<typeof testDb>>
let app: FastifyInstance
const basic = (password: string) => ({
  authorization: 'Basic ' + Buffer.from(`ops:${password}`).toString('base64'),
})

beforeAll(async () => {
  ctx = await testDb()
  app = buildApp({ config: testConfig, db: ctx.db, queue: new MemoryDeliveryQueue() })
  const source = await createSource(ctx.db)
  await createDestination(ctx.db, source.id, { name: 'crm' })
  await createDestination(ctx.db, source.id, {
    name: 'warehouse <eu>',
    url: 'https://wh.example.com/in',
  })
  const queue = new MemoryDeliveryQueue()
  for (let i = 1; i <= 3; i++)
    await fanOut(ctx.db, queue, (await createEvent(ctx.db, source.id, `evt_${i}`)).id)
  await ctx.db.update(deliveries).set({ status: 'succeeded', deliveredAt: new Date() })
  const [one] = await ctx.db.select().from(deliveries).limit(1)
  await ctx.db
    .update(deliveries)
    .set({
      status: 'dead',
      deliveredAt: null,
      attempts: 8,
      lastError: 'HTTP 500: <html>oops</html>',
    })
    .where(eq(deliveries.id, one!.id))
})
afterAll(async () => {
  await app.close()
  await ctx.close()
})

describe('status data', () => {
  it('counts the last 24 hours', async () => {
    const data = await loadStatus(ctx.db)

    expect(data.totals).toEqual({ received: 3, succeeded: 5, retrying: 0, dead: 1 })
    expect(data.destinations).toHaveLength(2)
    expect(data.destinations.every((d) => d.hours.length === 24)).toBe(true)
    expect(data.failures).toHaveLength(1)
  })

  it('puts the current hour in the last cell', async () => {
    const data = await loadStatus(ctx.db)
    const total = data.destinations.reduce((n, d) => {
      const last = d.hours.at(-1)!
      return n + last.succeeded + last.dead
    }, 0)
    expect(total).toBe(6)
  })
})

describe('status page', () => {
  it('leads with the problem and escapes everything from the database', async () => {
    const html = renderStatus(await loadStatus(ctx.db))

    expect(html).toContain('1 delivery gave up in the last 24 hours.')
    expect(html).toContain('warehouse &lt;eu&gt;')
    expect(html).toContain('HTTP 500: &lt;html&gt;oops&lt;/html&gt;')
    expect(html).not.toContain('<html>oops')
  })

  it('asks for the admin token as a Basic password', async () => {
    const none = await app.inject({ method: 'GET', url: '/status' })
    const wrong = await app.inject({ method: 'GET', url: '/status', headers: basic('nope') })
    const right = await app.inject({
      method: 'GET',
      url: '/status',
      headers: basic(testConfig.ADMIN_TOKEN),
    })

    expect(none.statusCode).toBe(401)
    expect(none.headers['www-authenticate']).toContain('Basic')
    expect(wrong.statusCode).toBe(401)
    expect(right.statusCode).toBe(200)
    expect(right.headers['content-type']).toContain('text/html')
    expect(right.headers['content-security-policy']).toContain("default-src 'none'")
  })
})
