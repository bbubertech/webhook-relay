import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { connect, runMigrations } from './db/index.js'

const config = loadConfig()
await runMigrations(config.DATABASE_URL)
const { db, close } = connect(config.DATABASE_URL)
const app = buildApp({ config, db })

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down')
    void app
      .close()
      .then(close)
      .then(() => process.exit(0))
  })
}

await app.listen({ port: config.PORT, host: config.HOST })
