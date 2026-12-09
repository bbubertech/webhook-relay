import { randomBytes } from 'node:crypto'
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { z } from 'zod'
import type { Db } from '../db/index.js'
import { deliveries, deliveryStatuses, destinations, events, sources } from '../db/schema.js'
import type { DeliveryQueue } from '../delivery/queue.js'
import { loadStatus } from '../status/queries.js'
import { requireToken } from './auth.js'
import { destinationUrlProblem } from './urls.js'

export interface AdminOptions {
  db: Db
  queue: DeliveryQueue
  token: string
  allowHttpDestinations: boolean
}

const newSecret = (prefix: string) => `${prefix}_${randomBytes(24).toString('base64url')}`
const id = z.object({ id: z.string().uuid() })
const eventTypes = z.array(z.string().min(1).max(200)).max(50)

function parse<T extends z.ZodType>(
  schema: T,
  data: unknown,
  reply: FastifyReply,
): z.infer<T> | undefined {
  const result = schema.safeParse(data)
  if (result.success) return result.data
  void reply.code(422).send({
    error: 'validation_failed',
    issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  })
  return undefined
}

// Secrets are shown once, when they are created or rotated, and never listed.
const publicSource = {
  id: sources.id,
  slug: sources.slug,
  name: sources.name,
  createdAt: sources.createdAt,
}
const publicDestination = {
  id: destinations.id,
  sourceId: destinations.sourceId,
  name: destinations.name,
  url: destinations.url,
  eventTypes: destinations.eventTypes,
  active: destinations.active,
  createdAt: destinations.createdAt,
}

export const adminRoutes: FastifyPluginAsync<AdminOptions> = async (
  app,
  { db, queue, token, allowHttpDestinations },
) => {
  app.addHook('onRequest', requireToken(token))

  const urlField = z.string().superRefine((value, ctx) => {
    const problem = destinationUrlProblem(value, allowHttpDestinations)
    if (problem) ctx.addIssue({ code: 'custom', message: `URL ${problem}` })
  })

  // The same numbers as the status page, as JSON, for dashboards such as relay-console.
  app.get('/stats', async () => {
    const now = new Date()
    const status = await loadStatus(db, now)
    const since = new Date(now.getTime() - 24 * 3_600_000)
    const perSource = await db
      .select({
        id: sources.id,
        slug: sources.slug,
        name: sources.name,
        received: sql<number>`count(${events.id})::int`,
      })
      .from(sources)
      .leftJoin(
        events,
        and(eq(events.sourceId, sources.id), sql`${events.receivedAt} >= ${since.toISOString()}`),
      )
      .groupBy(sources.id)
      .orderBy(sources.slug)
    return {
      generatedAt: now.toISOString(),
      totals: status.totals,
      sources: perSource,
      destinations: status.destinations,
      failures: status.failures,
    }
  })

  // Sources

  app.get('/sources', async () => db.select(publicSource).from(sources).orderBy(sources.slug))

  app.post('/sources', async (req, reply) => {
    const body = parse(
      z.object({ slug: z.string().regex(/^[a-z0-9-]{1,64}$/), name: z.string().min(1).max(200) }),
      req.body,
      reply,
    )
    if (!body) return
    const [row] = await db
      .insert(sources)
      .values({ ...body, secret: newSecret('whsec') })
      .onConflictDoNothing({ target: sources.slug })
      .returning()
    if (!row) return reply.code(409).send({ error: 'slug_taken' })
    return reply.code(201).send(row)
  })

  app.post('/sources/:id/rotate-secret', async (req, reply) => {
    const params = parse(id, req.params, reply)
    if (!params) return
    const [row] = await db
      .update(sources)
      .set({ secret: newSecret('whsec') })
      .where(eq(sources.id, params.id))
      .returning()
    return row ? row : reply.code(404).send({ error: 'not_found' })
  })

  app.delete('/sources/:id', async (req, reply) => {
    const params = parse(id, req.params, reply)
    if (!params) return
    const [row] = await db
      .delete(sources)
      .where(eq(sources.id, params.id))
      .returning({ id: sources.id })
    return row ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' })
  })

  // Destinations

  app.get('/destinations', async (req, reply) => {
    const query = parse(z.object({ source: z.string().uuid().optional() }), req.query, reply)
    if (!query) return
    return db
      .select(publicDestination)
      .from(destinations)
      .where(query.source ? eq(destinations.sourceId, query.source) : undefined)
      .orderBy(destinations.name)
  })

  app.post('/destinations', async (req, reply) => {
    const body = parse(
      z.object({
        sourceId: z.string().uuid(),
        name: z.string().min(1).max(200),
        url: urlField,
        eventTypes: eventTypes.default([]),
      }),
      req.body,
      reply,
    )
    if (!body) return
    const [source] = await db
      .select({ id: sources.id })
      .from(sources)
      .where(eq(sources.id, body.sourceId))
    if (!source) return reply.code(422).send({ error: 'unknown_source' })
    const [row] = await db
      .insert(destinations)
      .values({ ...body, secret: newSecret('dest') })
      .returning()
    return reply.code(201).send(row)
  })

  app.patch('/destinations/:id', async (req, reply) => {
    const params = parse(id, req.params, reply)
    const body = params
      ? parse(
          z
            .object({
              name: z.string().min(1).max(200),
              url: urlField,
              eventTypes,
              active: z.boolean(),
            })
            .partial()
            .refine((b) => Object.keys(b).length > 0, 'nothing to change'),
          req.body,
          reply,
        )
      : undefined
    if (!params || !body) return
    const [row] = await db
      .update(destinations)
      .set(body)
      .where(eq(destinations.id, params.id))
      .returning(publicDestination)
    return row ? row : reply.code(404).send({ error: 'not_found' })
  })

  app.delete('/destinations/:id', async (req, reply) => {
    const params = parse(id, req.params, reply)
    if (!params) return
    const [row] = await db
      .delete(destinations)
      .where(eq(destinations.id, params.id))
      .returning({ id: destinations.id })
    return row ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' })
  })

  // Events, newest first, paged with a "before" cursor so pages stay stable while new
  // events arrive.

  app.get('/events', async (req, reply) => {
    const query = parse(
      z.object({
        source: z.string().uuid().optional(),
        type: z.string().max(200).optional(),
        before: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      req.query,
      reply,
    )
    if (!query) return
    const where: SQL[] = []
    if (query.source) where.push(eq(events.sourceId, query.source))
    if (query.type) where.push(eq(events.type, query.type))
    if (query.before) {
      const cursor = decodeCursor(query.before)
      if (!cursor) {
        return reply.code(422).send({
          error: 'validation_failed',
          issues: [{ path: 'before', message: 'Use the "next" value from the previous page' }],
        })
      }
      // Row comparison on (received_at, id) matches the sort order exactly, so events
      // that share a timestamp are neither skipped nor repeated between pages.
      where.push(
        sql`(${events.receivedAt}, ${events.id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`,
      )
    }

    const rows = await db
      .select({
        id: events.id,
        sourceId: events.sourceId,
        externalId: events.externalId,
        type: events.type,
        receivedAt: events.receivedAt,
        // Full microsecond precision; a JavaScript Date would round it to milliseconds.
        exactAt: sql<string>`to_char(${events.receivedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(events)
      .where(and(...where))
      .orderBy(desc(events.receivedAt), desc(events.id))
      .limit(query.limit + 1)

    const page = rows.slice(0, query.limit)
    const last = page.at(-1)
    return {
      data: page.map(({ exactAt: _exactAt, ...event }) => event),
      next: rows.length > query.limit && last ? encodeCursor(last.exactAt, last.id) : null,
    }
  })

  app.get('/events/:id', async (req, reply) => {
    const params = parse(id, req.params, reply)
    if (!params) return
    const [event] = await db.select().from(events).where(eq(events.id, params.id))
    if (!event) return reply.code(404).send({ error: 'not_found' })
    const attempts = await db
      .select({ ...deliveryFields, destination: destinations.name })
      .from(deliveries)
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .where(eq(deliveries.eventId, event.id))
      .orderBy(destinations.name)
    return { ...event, deliveries: attempts }
  })

  // Deliveries

  app.get('/deliveries', async (req, reply) => {
    const query = parse(
      z.object({
        status: z.enum(deliveryStatuses).optional(),
        destination: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      req.query,
      reply,
    )
    if (!query) return
    const where: SQL[] = []
    if (query.status) where.push(eq(deliveries.status, query.status))
    if (query.destination) where.push(eq(deliveries.destinationId, query.destination))
    return db
      .select(deliveryFields)
      .from(deliveries)
      .where(and(...where))
      .orderBy(desc(deliveries.updatedAt))
      .limit(query.limit)
  })

  app.post('/deliveries/:id/retry', async (req, reply) => {
    const params = parse(id, req.params, reply)
    if (!params) return
    // A manual retry starts over with a fresh attempt budget.
    const [row] = await db
      .update(deliveries)
      .set({ status: 'pending', attempts: 0, nextAttemptAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(deliveries.id, params.id), inArray(deliveries.status, ['dead', 'retrying'])))
      .returning(deliveryFields)
    if (!row) {
      const [exists] = await db
        .select({ status: deliveries.status })
        .from(deliveries)
        .where(eq(deliveries.id, params.id))
      return exists
        ? reply.code(409).send({ error: 'not_retryable', status: exists.status })
        : reply.code(404).send({ error: 'not_found' })
    }
    await queue.enqueue(row.id)
    return reply.code(202).send(row)
  })
}

const deliveryFields = {
  id: deliveries.id,
  eventId: deliveries.eventId,
  destinationId: deliveries.destinationId,
  status: deliveries.status,
  attempts: deliveries.attempts,
  nextAttemptAt: deliveries.nextAttemptAt,
  lastStatusCode: deliveries.lastStatusCode,
  lastError: deliveries.lastError,
  deliveredAt: deliveries.deliveredAt,
  updatedAt: deliveries.updatedAt,
}

/** An opaque "next page" value: the last row's exact timestamp and id. */
function encodeCursor(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`).toString('base64url')
}

function decodeCursor(value: string): { at: string; id: string } | undefined {
  const [at, id] = Buffer.from(value, 'base64url').toString().split('|')
  const valid =
    at && id && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(at) && z.string().uuid().safeParse(id).success
  return valid ? { at, id } : undefined
}
