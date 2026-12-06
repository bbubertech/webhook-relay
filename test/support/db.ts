import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { migrationsFolder, schema, type Db } from '../../src/db/index.js'

/** A fresh in-memory Postgres with the real migrations applied. */
export async function testDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new PGlite()
  const db = drizzle(client, { schema })
  await migrate(db, { migrationsFolder })
  return { db: db as unknown as Db, close: () => client.close() }
}

export const testConfig = {
  LOG_LEVEL: 'silent',
  SIGNATURE_TOLERANCE_SECONDS: 300,
  BODY_LIMIT_BYTES: 1_048_576,
  ADMIN_TOKEN: 'test-admin-token-that-is-long-enough',
  ALLOW_HTTP_DESTINATIONS: false,
} as const
