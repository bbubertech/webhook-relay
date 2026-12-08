import { defineConfig } from 'vitest/config'

// Runs against real Postgres and Redis (the CI service containers).
export default defineConfig({
  test: {
    include: ['e2e/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
