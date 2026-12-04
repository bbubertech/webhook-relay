import Fastify, { type FastifyInstance } from 'fastify'
import type { Config } from './config.js'
import type { Db } from './db/index.js'
import { ingestRoutes } from './routes/ingest.js'

export interface AppOptions {
  config: Pick<Config, 'LOG_LEVEL' | 'SIGNATURE_TOLERANCE_SECONDS' | 'BODY_LIMIT_BYTES'>
  db: Db
  onEvent?: (eventId: string) => Promise<void>
}

export function buildApp({ config, db, onEvent }: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
    bodyLimit: config.BODY_LIMIT_BYTES,
  })

  app.get('/health', async () => ({ status: 'ok' }))

  app.register(ingestRoutes, { db, toleranceSeconds: config.SIGNATURE_TOLERANCE_SECONDS, onEvent })

  return app
}
