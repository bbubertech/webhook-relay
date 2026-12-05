import { and, eq } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { deliveries, destinations, events } from '../db/schema.js'
import type { DeliveryQueue } from './queue.js'

/**
 * Create one delivery per matching destination and queue them. Safe to call twice
 * for the same event: existing deliveries are left alone and not queued again.
 */
export async function fanOut(db: Db, queue: DeliveryQueue, eventId: string): Promise<string[]> {
  const [event] = await db.select().from(events).where(eq(events.id, eventId)).limit(1)
  if (!event) return []

  const targets = await db
    .select()
    .from(destinations)
    .where(and(eq(destinations.sourceId, event.sourceId), eq(destinations.active, true)))

  const matching = targets.filter(
    (d) => d.eventTypes.length === 0 || d.eventTypes.includes(event.type),
  )
  if (matching.length === 0) return []

  const created = await db
    .insert(deliveries)
    .values(matching.map((d) => ({ eventId: event.id, destinationId: d.id })))
    .onConflictDoNothing({ target: [deliveries.eventId, deliveries.destinationId] })
    .returning({ id: deliveries.id })

  for (const { id } of created) await queue.enqueue(id)
  return created.map((c) => c.id)
}
