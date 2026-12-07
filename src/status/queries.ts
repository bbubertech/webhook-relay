import { sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/index.js'

export interface HourCell {
  hour: Date
  succeeded: number
  retrying: number
  dead: number
}

export interface DestinationRow {
  id: string
  name: string
  source: string
  url: string
  active: boolean
  hours: HourCell[]
  succeeded: number
  failed: number
  lastDeliveredAt: Date | null
}

export interface Failure {
  deliveryId: string
  destination: string
  eventType: string
  externalId: string
  status: 'retrying' | 'dead'
  attempts: number
  lastError: string | null
  updatedAt: Date
}

export interface StatusData {
  now: Date
  totals: { received: number; succeeded: number; retrying: number; dead: number }
  destinations: DestinationRow[]
  failures: Failure[]
}

const HOURS = 24

// node-postgres and PGlite both answer raw queries with { rows }.
async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown as { rows: T[] }
  return result.rows
}

/** Everything the status page shows, for the 24 hours before `now`. */
export async function loadStatus(db: Db, now = new Date()): Promise<StatusData> {
  const since = new Date(now.getTime() - HOURS * 3_600_000)
  const sinceIso = since.toISOString()

  const [totals] = await rows<{
    received: number
    succeeded: number
    retrying: number
    dead: number
  }>(
    db,
    sql`
      select
        (select count(*)::int from events where received_at >= ${sinceIso}) as received,
        count(*) filter (where status = 'succeeded')::int as succeeded,
        count(*) filter (where status = 'retrying')::int as retrying,
        count(*) filter (where status = 'dead')::int as dead
      from deliveries
      where created_at >= ${sinceIso}
    `,
  )

  const dests = await rows<{
    id: string
    name: string
    source: string
    url: string
    active: boolean
    last_delivered_at: string | null
  }>(
    db,
    sql`
      select d.id, d.name, s.slug as source, d.url, d.active,
             (select max(delivered_at) from deliveries x where x.destination_id = d.id) as last_delivered_at
      from destinations d
      join sources s on s.id = d.source_id
      order by d.active desc, s.slug, d.name
    `,
  )

  const buckets = await rows<{ destination_id: string; hour: string; status: string; n: number }>(
    db,
    sql`
      select destination_id, date_trunc('hour', created_at) as hour, status, count(*)::int as n
      from deliveries
      where created_at >= ${sinceIso}
      group by 1, 2, 3
    `,
  )

  const firstHour = Math.floor(now.getTime() / 3_600_000) - (HOURS - 1)
  const destinations: DestinationRow[] = dests.map((d) => {
    const hours: HourCell[] = Array.from({ length: HOURS }, (_, i) => ({
      hour: new Date((firstHour + i) * 3_600_000),
      succeeded: 0,
      retrying: 0,
      dead: 0,
    }))
    let succeeded = 0
    let failed = 0
    for (const b of buckets) {
      if (b.destination_id !== d.id) continue
      const cell = hours[Math.floor(new Date(b.hour).getTime() / 3_600_000) - firstHour]
      if (!cell) continue
      if (b.status === 'succeeded') {
        cell.succeeded += b.n
        succeeded += b.n
      } else if (b.status === 'dead') {
        cell.dead += b.n
        failed += b.n
      } else {
        cell.retrying += b.n
      }
    }
    return {
      id: d.id,
      name: d.name,
      source: d.source,
      url: d.url,
      active: d.active,
      hours,
      succeeded,
      failed,
      lastDeliveredAt: d.last_delivered_at ? new Date(d.last_delivered_at) : null,
    }
  })

  const failureRows = await rows<{
    id: string
    destination: string
    type: string
    external_id: string
    status: 'retrying' | 'dead'
    attempts: number
    last_error: string | null
    updated_at: string
  }>(
    db,
    sql`
      select x.id, d.name as destination, e.type, e.external_id, x.status, x.attempts, x.last_error, x.updated_at
      from deliveries x
      join destinations d on d.id = x.destination_id
      join events e on e.id = x.event_id
      where x.status in ('retrying', 'dead')
      order by x.updated_at desc
      limit 8
    `,
  )
  const failures = failureRows.map((f) => ({
    deliveryId: f.id,
    destination: f.destination,
    eventType: f.type,
    externalId: f.external_id,
    status: f.status,
    attempts: f.attempts,
    lastError: f.last_error,
    updatedAt: new Date(f.updated_at),
  }))

  return {
    now,
    totals: totals ?? { received: 0, succeeded: 0, retrying: 0, dead: 0 },
    destinations,
    failures,
  }
}
