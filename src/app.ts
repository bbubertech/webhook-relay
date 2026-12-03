import Fastify, { type FastifyInstance } from 'fastify'
import type { Config } from './config.js'

export interface AppOptions {
  config: Pick<Config, 'LOG_LEVEL'>
}

export function buildApp({ config }: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
    disableRequestLogging: false,
  })

  app.get('/health', async () => ({ status: 'ok' }))

  return app
}
