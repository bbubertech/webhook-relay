import { describe, expect, it } from 'vitest'
import { backoffMs, parseRetryAfter } from '../src/delivery/backoff.js'

describe('backoffMs', () => {
  it('doubles the ceiling each attempt', () => {
    const top = () => 0.999999
    expect(backoffMs(1, { random: top })).toBe(9_999)
    expect(backoffMs(2, { random: top })).toBe(19_999)
    expect(backoffMs(4, { random: top })).toBe(79_999)
  })

  it('stays under the cap', () => {
    expect(backoffMs(40, { random: () => 0.999999, capMs: 60_000 })).toBe(59_999)
  })

  it('can be zero with full jitter', () => {
    expect(backoffMs(3, { random: () => 0 })).toBe(0)
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(parseRetryAfter('120', now)).toBe(120_000)
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:30 GMT', now)).toBe(30_000)
    expect(parseRetryAfter('soon', now)).toBeUndefined()
    expect(parseRetryAfter(null, now)).toBeUndefined()
  })
})
