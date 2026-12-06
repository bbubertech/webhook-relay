import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'

/** Bearer token check. Both sides are hashed first so the comparison is constant-time. */
export function requireToken(token: string) {
  const expected = createHash('sha256').update(token).digest()

  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization ?? ''
    const given = header.startsWith('Bearer ') ? header.slice(7) : ''
    const digest = createHash('sha256').update(given).digest()
    if (!given || !timingSafeEqual(digest, expected)) {
      return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthorized' })
    }
  }
}
