/**
 * Render the status page from a day of made-up traffic, without Postgres or Redis.
 * Used for the screenshot in docs/; run with `npx tsx scripts/demo-status.ts > out.html`.
 */
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { migrationsFolder, schema, type Db } from '../src/db/index.js'
import { deliveries, destinations, events, sources } from '../src/db/schema.js'
import { renderStatus } from '../src/status/page.js'
import { loadStatus } from '../src/status/queries.js'

const client = new PGlite()
const db = drizzle(client, { schema }) as unknown as Db
await migrate(drizzle(client), { migrationsFolder })

let seed = 7
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646

const [billing] = await db
  .insert(sources)
  .values({ slug: 'billing', name: 'Billing', secret: 's' })
  .returning()
const [shop] = await db
  .insert(sources)
  .values({ slug: 'shop', name: 'Shop', secret: 's' })
  .returning()

const targets = [
  {
    source: billing!,
    name: 'CRM sync',
    url: 'https://crm.northwind.example/hooks/billing',
    fail: 0,
    retry: 0.004,
  },
  {
    source: billing!,
    name: 'Ledger',
    url: 'https://ledger.internal-apps.example/in',
    fail: 0.002,
    retry: 0.01,
    outage: [16, 17],
  },
  {
    source: shop!,
    name: 'Warehouse',
    url: 'https://wms.example.net/webhooks',
    fail: 0,
    retry: 0.01,
  },
  {
    source: shop!,
    name: 'Email service',
    url: 'https://mail.example.org/events',
    fail: 0,
    retry: 0,
  },
  {
    source: shop!,
    name: 'Old analytics',
    url: 'https://legacy.example.com/collect',
    fail: 0,
    retry: 0,
    paused: true,
  },
]

const now = Date.now()
const types = [
  'invoice.paid',
  'invoice.created',
  'order.placed',
  'order.shipped',
  'customer.updated',
]
let n = 0
for (const t of targets) {
  const [dest] = await db
    .insert(destinations)
    .values({ sourceId: t.source.id, name: t.name, url: t.url, secret: 's', active: !t.paused })
    .returning()
  if (t.paused) continue
  for (let h = 23; h >= 0; h--) {
    const perHour = 8 + Math.floor(rand() * 30 * (h > 6 && h < 15 ? 0.4 : 1))
    for (let i = 0; i < perHour; i++) {
      const at = new Date(now - h * 3_600_000 - Math.floor(rand() * 3_000_000))
      const [event] = await db
        .insert(events)
        .values({
          sourceId: t.source.id,
          externalId: `evt_${++n}`,
          type: types[n % types.length]!,
          payload: {},
          receivedAt: at,
        })
        .returning()
      const inOutage = t.outage?.includes(23 - h)
      const r = rand()
      const status =
        inOutage && r < 0.35
          ? 'dead'
          : r < t.fail
            ? 'dead'
            : r < t.fail + t.retry
              ? 'retrying'
              : 'succeeded'
      await db.insert(deliveries).values({
        eventId: event!.id,
        destinationId: dest!.id,
        status,
        attempts: status === 'succeeded' ? 1 : status === 'dead' ? 8 : 3,
        lastStatusCode: status === 'succeeded' ? 200 : 503,
        lastError:
          status === 'succeeded'
            ? null
            : status === 'dead'
              ? 'HTTP 503: upstream connect error (gave up after 8 attempts)'
              : 'timed out after 10000 ms',
        deliveredAt: status === 'succeeded' ? at : null,
        createdAt: at,
        updatedAt: new Date(at.getTime() + 60_000),
      })
    }
  }
}

process.stdout.write(renderStatus(await loadStatus(db, new Date(now))))
await client.close()
