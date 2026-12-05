/**
 * Exponential backoff with full jitter: a random wait between zero and
 * base * 2^(attempt-1), capped. Jitter keeps a recovering destination from being hit
 * by every retry at the same second.
 */
export function backoffMs(
  attempt: number,
  { baseMs = 10_000, capMs = 6 * 60 * 60_000, random = Math.random } = {},
): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1))
  return Math.floor(random() * ceiling)
}

/** Seconds or an HTTP date, as servers send it. Returns milliseconds, or undefined. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}
