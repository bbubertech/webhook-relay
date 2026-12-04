import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * HMAC-SHA256 over "{timestamp}.{body}", sent as "sha256=<hex>". This is the scheme
 * laravel-saas-api uses, so its webhooks verify here without any adapter.
 */
export function sign(secret: string, timestamp: number, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
}

export type VerifyResult =
  { ok: true } | { ok: false; reason: 'missing_headers' | 'bad_timestamp' | 'stale' | 'mismatch' }

export interface VerifyInput {
  secret: string
  body: string
  signature: string | undefined
  timestamp: string | undefined
  toleranceSeconds?: number
  now?: number
}

export function verify(input: VerifyInput): VerifyResult {
  const { secret, body, signature, timestamp, toleranceSeconds = 300 } = input
  if (!signature || !timestamp) return { ok: false, reason: 'missing_headers' }

  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' }
  const ts = Number(timestamp)
  const now = input.now ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - ts) > toleranceSeconds) return { ok: false, reason: 'stale' }

  const expected = Buffer.from(sign(secret, ts, body))
  const given = Buffer.from(signature)
  // timingSafeEqual throws on different lengths, and the length itself is not a secret.
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: 'mismatch' }
  }
  return { ok: true }
}
