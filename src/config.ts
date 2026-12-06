import { z } from 'zod'

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url().default('postgres://relay:relay@localhost:5432/relay'),
  SIGNATURE_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(300),
  BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1_048_576),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
  DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(30).default(8),
  DELIVERY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
  // Only the API server needs it; the worker runs without one.
  ADMIN_TOKEN: z.string().min(32, 'must be at least 32 characters').optional(),
  ALLOW_HTTP_DESTINATIONS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
})

export type Config = z.infer<typeof schema>

/**
 * Read settings from the environment once at start-up and fail fast with a clear
 * message if something is missing or malformed.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`)
  }
  return parsed.data
}
