import type { Db } from '../../src/db/index.js'
import { destinations, events, sources } from '../../src/db/schema.js'
import { sign } from '../../src/signature.js'

export async function createSource(db: Db, slug = 'billing', secret = 'whsec_test') {
  const [row] = await db.insert(sources).values({ slug, name: slug, secret }).returning()
  return row!
}

/** Headers exactly as laravel-saas-api sends them. */
export function signedHeaders(secret: string, body: string, id: string, at = Date.now()) {
  const ts = Math.floor(at / 1000)
  return {
    'content-type': 'application/json',
    'x-webhook-id': id,
    'x-webhook-event': 'invoice.paid',
    'x-webhook-timestamp': String(ts),
    'x-webhook-signature': sign(secret, ts, body),
  }
}

export async function createDestination(
  db: Db,
  sourceId: string,
  overrides: Partial<typeof destinations.$inferInsert> = {},
) {
  const [row] = await db
    .insert(destinations)
    .values({
      sourceId,
      name: 'crm',
      url: 'https://crm.example.test/hooks',
      secret: 'dest_secret',
      ...overrides,
    })
    .returning()
  return row!
}

export async function createEvent(
  db: Db,
  sourceId: string,
  externalId = 'evt_1',
  type = 'invoice.paid',
) {
  const [row] = await db
    .insert(events)
    .values({ sourceId, externalId, type, payload: { amount: 4900 } })
    .returning()
  return row!
}
