import type { Db } from '../../src/db/index.js'
import { sources } from '../../src/db/schema.js'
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
