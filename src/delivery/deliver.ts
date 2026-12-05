import { and, eq, inArray, lte, sql } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { deliveries, destinations, events } from '../db/schema.js'
import { sign } from '../signature.js'
import { backoffMs, parseRetryAfter } from './backoff.js'

export interface DeliverOptions {
  fetch?: typeof fetch
  maxAttempts?: number
  timeoutMs?: number
  now?: () => Date
  random?: () => number
}

export type DeliverOutcome =
  | { kind: 'skipped' }
  | { kind: 'succeeded'; status: number }
  | { kind: 'retry'; inMs: number; reason: string }
  | { kind: 'dead'; reason: string }

/**
 * Make one attempt at sending a delivery.
 *
 * The row is claimed first by pushing next_attempt_at past the request timeout, so a
 * duplicate job or a second worker finds nothing to do, and a worker that dies
 * mid-request leaves the row to be picked up again once the lease runs out.
 */
export async function deliver(
  db: Db,
  deliveryId: string,
  opts: DeliverOptions = {},
): Promise<DeliverOutcome> {
  const { fetch: doFetch = fetch, maxAttempts = 8, timeoutMs = 10_000, random = Math.random } = opts
  const now = opts.now?.() ?? new Date()
  const lease = new Date(now.getTime() + timeoutMs + 30_000)

  const [claimed] = await db
    .update(deliveries)
    .set({ nextAttemptAt: lease, attempts: sql`${deliveries.attempts} + 1`, updatedAt: now })
    .where(
      and(
        eq(deliveries.id, deliveryId),
        inArray(deliveries.status, ['pending', 'retrying']),
        lte(deliveries.nextAttemptAt, now),
      ),
    )
    .returning()
  if (!claimed) return { kind: 'skipped' }

  const [row] = await db
    .select({ event: events, destination: destinations })
    .from(events)
    .innerJoin(destinations, eq(destinations.id, claimed.destinationId))
    .where(eq(events.id, claimed.eventId))
    .limit(1)
  if (!row)
    return finish(db, deliveryId, now, { kind: 'dead', reason: 'event or destination was removed' })
  const { event, destination } = row

  const body = JSON.stringify({
    id: event.externalId,
    event: event.type,
    received_at: event.receivedAt.toISOString(),
    data: event.payload,
  })
  const timestamp = Math.floor(now.getTime() / 1000)

  let status: number
  let retryAfter: string | null = null
  let snippet = ''
  try {
    const res = await doFetch(destination.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'webhook-relay/0.1',
        'x-webhook-id': event.externalId,
        'x-webhook-event': event.type,
        'x-webhook-timestamp': String(timestamp),
        'x-webhook-signature': sign(destination.secret, timestamp, body),
        'x-relay-delivery': claimed.id,
        'x-relay-attempt': String(claimed.attempts),
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    status = res.status
    retryAfter = res.headers.get('retry-after')
    if (!res.ok) snippet = (await res.text().catch(() => '')).slice(0, 300)
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'TimeoutError'
        ? `timed out after ${timeoutMs} ms`
        : String(err)
    return failed(db, claimed.id, claimed.attempts, now, { reason, maxAttempts, random })
  }

  if (status >= 200 && status < 300) {
    return finish(db, claimed.id, now, { kind: 'succeeded', status }, status)
  }

  const reason = `HTTP ${status}${snippet ? `: ${snippet}` : ''}`
  // A 4xx other than these will not fix itself by waiting, so stop now.
  const retryable =
    status >= 500 || status === 408 || status === 409 || status === 425 || status === 429
  if (!retryable) return finish(db, claimed.id, now, { kind: 'dead', reason }, status)

  return failed(db, claimed.id, claimed.attempts, now, {
    reason,
    status,
    maxAttempts,
    random,
    retryAfterMs: parseRetryAfter(retryAfter, now.getTime()),
  })
}

async function failed(
  db: Db,
  id: string,
  attempts: number,
  now: Date,
  o: {
    reason: string
    status?: number
    maxAttempts: number
    random: () => number
    retryAfterMs?: number
  },
): Promise<DeliverOutcome> {
  if (attempts >= o.maxAttempts) {
    return finish(
      db,
      id,
      now,
      { kind: 'dead', reason: `${o.reason} (gave up after ${attempts} attempts)` },
      o.status,
    )
  }
  // Respect Retry-After, but never wait less than our own backoff would.
  const inMs = Math.max(backoffMs(attempts, { random: o.random }), o.retryAfterMs ?? 0)
  await db
    .update(deliveries)
    .set({
      status: 'retrying',
      nextAttemptAt: new Date(now.getTime() + inMs),
      lastStatusCode: o.status ?? null,
      lastError: o.reason,
      updatedAt: now,
    })
    .where(eq(deliveries.id, id))
  return { kind: 'retry', inMs, reason: o.reason }
}

async function finish(
  db: Db,
  id: string,
  now: Date,
  outcome: Extract<DeliverOutcome, { kind: 'succeeded' | 'dead' }>,
  status?: number,
): Promise<DeliverOutcome> {
  await db
    .update(deliveries)
    .set(
      outcome.kind === 'succeeded'
        ? {
            status: 'succeeded',
            deliveredAt: now,
            lastStatusCode: status,
            lastError: null,
            updatedAt: now,
          }
        : {
            status: 'dead',
            lastStatusCode: status ?? null,
            lastError: outcome.reason,
            updatedAt: now,
          },
    )
    .where(eq(deliveries.id, id))
  return outcome
}

/**
 * Find deliveries that are due but have no job, for example after Redis lost its
 * data or a worker crashed mid-request, so the worker can queue them again.
 */
export async function dueDeliveries(db: Db, now = new Date(), limit = 500): Promise<string[]> {
  const rows = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(
      and(inArray(deliveries.status, ['pending', 'retrying']), lte(deliveries.nextAttemptAt, now)),
    )
    .orderBy(deliveries.nextAttemptAt)
    .limit(limit)
  return rows.map((r) => r.id)
}
