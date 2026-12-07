import Fastify, { type FastifyInstance } from 'fastify'
import { adminRoutes } from './admin/routes.js'
import type { Config } from './config.js'
import type { Db } from './db/index.js'
import { fanOut } from './delivery/fanout.js'
import type { DeliveryQueue } from './delivery/queue.js'
import { ingestRoutes } from './routes/ingest.js'
import { statusRoutes } from './status/routes.js'

export interface AppOptions {
  config: Pick<
    Config,
    | 'LOG_LEVEL'
    | 'SIGNATURE_TOLERANCE_SECONDS'
    | 'BODY_LIMIT_BYTES'
    | 'ADMIN_TOKEN'
    | 'ALLOW_HTTP_DESTINATIONS'
  >
  db: Db
  queue: DeliveryQueue
}

export function buildApp({ config, db, queue }: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
    bodyLimit: config.BODY_LIMIT_BYTES,
  })

  app.get('/health', async () => ({ status: 'ok' }))

  app.register(ingestRoutes, {
    db,
    toleranceSeconds: config.SIGNATURE_TOLERANCE_SECONDS,
    onEvent: async (eventId) => {
      await fanOut(db, queue, eventId)
    },
  })

  if (config.ADMIN_TOKEN) {
    app.register(adminRoutes, {
      prefix: '/api',
      db,
      queue,
      token: config.ADMIN_TOKEN,
      allowHttpDestinations: config.ALLOW_HTTP_DESTINATIONS,
    })
    app.register(statusRoutes, { db, token: config.ADMIN_TOKEN })
  } else {
    app.log.warn('ADMIN_TOKEN is not set, so the admin API and status page are disabled')
  }

  return app
}
