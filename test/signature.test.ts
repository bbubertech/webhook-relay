import { describe, expect, it } from 'vitest'
import { sign, verify } from '../src/signature.js'

const secret = 'whsec_test'
const body = '{"id":"evt_1","event":"invoice.paid"}'
const now = 1_760_000_000

describe('sign', () => {
  it('matches the value laravel-saas-api produces', () => {
    // hash_hmac('sha256', '1760000000.' . $body, 'whsec_test') in PHP
    expect(sign(secret, now, body)).toBe(
      'sha256=59bd0e630dea294de6e7868adcf87e771a6d7a3de04557aa11189ec3b3c0af40',
    )
  })
})

describe('verify', () => {
  const good = { secret, body, signature: sign(secret, now, body), timestamp: String(now), now }

  it('accepts a fresh, correct signature', () => {
    expect(verify(good)).toEqual({ ok: true })
  })

  it('rejects a changed body', () => {
    expect(verify({ ...good, body: body.replace('paid', 'void') })).toEqual({
      ok: false,
      reason: 'mismatch',
    })
  })

  it('rejects the wrong secret', () => {
    expect(verify({ ...good, secret: 'other' }).ok).toBe(false)
  })

  it('rejects requests outside the tolerance window', () => {
    expect(verify({ ...good, now: now + 301 })).toEqual({ ok: false, reason: 'stale' })
    expect(verify({ ...good, now: now - 301 })).toEqual({ ok: false, reason: 'stale' })
    expect(verify({ ...good, now: now + 300 }).ok).toBe(true)
  })

  it('rejects missing or malformed headers', () => {
    expect(verify({ ...good, signature: undefined })).toEqual({
      ok: false,
      reason: 'missing_headers',
    })
    expect(verify({ ...good, timestamp: '12e9' })).toEqual({ ok: false, reason: 'bad_timestamp' })
    expect(verify({ ...good, signature: 'sha256=abc' })).toEqual({ ok: false, reason: 'mismatch' })
  })
})
