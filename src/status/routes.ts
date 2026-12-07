import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import type { Db } from '../db/index.js'
import { renderStatus } from './page.js'
import { loadStatus } from './queries.js'

/**
 * The status page uses HTTP Basic auth with the admin token as the password, so it
 * opens in a plain browser tab. Any user name is accepted.
 */
export const statusRoutes: FastifyPluginAsync<{ db: Db; token: string }> = async (
  app,
  { db, token },
) => {
  const expected = createHash('sha256').update(token).digest()

  app.get('/status', async (req, reply) => {
    const header = req.headers.authorization ?? ''
    const decoded = header.startsWith('Basic ')
      ? Buffer.from(header.slice(6), 'base64').toString()
      : ''
    const password = decoded.slice(decoded.indexOf(':') + 1)
    const given = createHash('sha256').update(password).digest()
    if (!decoded.includes(':') || !timingSafeEqual(given, expected)) {
      return reply
        .code(401)
        .header('www-authenticate', 'Basic realm="webhook-relay", charset="UTF-8"')
        .send()
    }

    const html = renderStatus(await loadStatus(db))
    return reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header(
        'content-security-policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'",
      )
      .send(html)
  })
}
