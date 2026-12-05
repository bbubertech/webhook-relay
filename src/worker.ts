import { loadConfig } from './config.js'
import { connect } from './db/index.js'
import { deliver, dueDeliveries } from './delivery/deliver.js'
import { BullDeliveryQueue, startBullWorker } from './delivery/queue.js'

const config = loadConfig()
const { db, close } = connect(config.DATABASE_URL)
const connection = { url: config.REDIS_URL, maxRetriesPerRequest: null }
const queue = new BullDeliveryQueue(connection)

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), msg, ...extra }))

const worker = startBullWorker(
  connection,
  async (deliveryId) => {
    const outcome = await deliver(db, deliveryId, {
      maxAttempts: config.DELIVERY_MAX_ATTEMPTS,
      timeoutMs: config.DELIVERY_TIMEOUT_MS,
    })
    if (outcome.kind === 'retry') await queue.enqueue(deliveryId, outcome.inMs)
    if (outcome.kind !== 'skipped') log('delivery attempt', { deliveryId, ...outcome })
  },
  config.WORKER_CONCURRENCY,
)

// The database is the source of truth; this sweep re-queues anything due that the
// queue no longer knows about.
const sweep = setInterval(() => {
  void dueDeliveries(db, new Date(Date.now() - 60_000))
    .then(async (ids) => {
      for (const id of ids) await queue.enqueue(id)
      if (ids.length > 0) log('re-queued overdue deliveries', { count: ids.length })
    })
    .catch((err: unknown) => log('sweep failed', { error: String(err) }))
}, 60_000)

log('worker started', { concurrency: config.WORKER_CONCURRENCY })

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(sweep)
    void worker
      .close()
      .then(() => queue.close())
      .then(close)
      .then(() => process.exit(0))
  })
}
