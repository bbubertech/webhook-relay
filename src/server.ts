import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { connect, runMigrations } from './db/index.js'
import { fanOut } from './delivery/fanout.js'
import { BullDeliveryQueue } from './delivery/queue.js'

const config = loadConfig()
await runMigrations(config.DATABASE_URL)
const { db, close } = connect(config.DATABASE_URL)
const queue = new BullDeliveryQueue({ url: config.REDIS_URL, maxRetriesPerRequest: null })
const app = buildApp({
  config,
  db,
  onEvent: async (eventId) => {
    await fanOut(db, queue, eventId)
  },
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down')
    void app
      .close()
      .then(() => queue.close())
      .then(close)
      .then(() => process.exit(0))
  })
}

await app.listen({ port: config.PORT, host: config.HOST })
