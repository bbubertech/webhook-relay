import { loadConfig } from './config.js'
import { runMigrations } from './db/index.js'

const config = loadConfig()
await runMigrations(config.DATABASE_URL)
console.log('migrations applied')
