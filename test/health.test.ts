import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { MemoryDeliveryQueue } from '../src/delivery/queue.js'
import { testConfig, testDb } from './support/db.js'

describe('GET /health', () => {
  let ctx: Awaited<ReturnType<typeof testDb>>
  beforeAll(async () => {
    ctx = await testDb()
  })
  afterAll(() => ctx.close())

  it('answers ok', async () => {
    const app = buildApp({ config: testConfig, db: ctx.db, queue: new MemoryDeliveryQueue() })

    const res = await app.inject({ method: 'GET', url: '/health' })

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
  })
})
