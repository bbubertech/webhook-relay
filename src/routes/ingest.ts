import { and, eq } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import type { Db } from '../db/index.js'
import { events, sources } from '../db/schema.js'
import { verify } from '../signature.js'

export interface IngestOptions {
  db: Db
  toleranceSeconds: number
  /** Called once for each event that was stored for the first time. */
  onEvent?: (eventId: string) => Promise<void>
}

const params = z.object({ source: z.string().regex(/^[a-z0-9-]{1,64}$/) })

// Only these headers are kept with the event. The signature is deliberately left out.
const KEPT_HEADERS = ['content-type', 'user-agent', 'x-webhook-event', 'x-webhook-id']

export const ingestRoutes: FastifyPluginAsync<IngestOptions> = async (app, opts) => {
  // Keep the body as the exact string the sender signed; re-serialising parsed JSON
  // would change whitespace and key order and break the signature.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    done(null, body)
  })

  app.post('/ingest/:source', async (req, reply) => {
    const parsedParams = params.safeParse(req.params)
    if (!parsedParams.success) return reply.code(404).send({ error: 'unknown_source' })

    const [source] = await opts.db
      .select()
      .from(sources)
      .where(eq(sources.slug, parsedParams.data.source))
      .limit(1)
    if (!source) return reply.code(404).send({ error: 'unknown_source' })

    const raw = typeof req.body === 'string' ? req.body : ''
    const result = verify({
      secret: source.secret,
      body: raw,
      signature: header(req.headers['x-webhook-signature']),
      timestamp: header(req.headers['x-webhook-timestamp']),
      toleranceSeconds: opts.toleranceSeconds,
    })
    if (!result.ok) {
      req.log.warn({ source: source.slug, reason: result.reason }, 'rejected webhook')
      return reply.code(401).send({ error: 'invalid_signature', reason: result.reason })
    }

    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch {
      return reply.code(400).send({ error: 'invalid_json' })
    }

    const body = z
      .object({ id: z.string().min(1).max(200).optional(), event: z.string().max(200).optional() })
      .passthrough()
      .safeParse(payload)
    const externalId =
      header(req.headers['x-webhook-id']) ?? (body.success ? body.data.id : undefined)
    if (!externalId) return reply.code(400).send({ error: 'missing_webhook_id' })
    const type =
      header(req.headers['x-webhook-event']) ??
      (body.success ? body.data.event : undefined) ??
      'unknown'

    const headers = Object.fromEntries(
      KEPT_HEADERS.flatMap((name) => {
        const value = header(req.headers[name])
        return value ? [[name, value]] : []
      }),
    )

    const [inserted] = await opts.db
      .insert(events)
      .values({ sourceId: source.id, externalId, type, payload, headers })
      .onConflictDoNothing({ target: [events.sourceId, events.externalId] })
      .returning({ id: events.id })

    if (inserted) {
      await opts.onEvent?.(inserted.id)
      return reply.code(202).send({ id: inserted.id, duplicate: false })
    }

    // Seen before: the sender is retrying. Answer 200 so it stops, and do nothing else.
    const [existing] = await opts.db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.sourceId, source.id), eq(events.externalId, externalId)))
      .limit(1)
    return reply.code(200).send({ id: existing?.id, duplicate: true })
  })
}

function header(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value
  return v && v.length > 0 ? v : undefined
}
