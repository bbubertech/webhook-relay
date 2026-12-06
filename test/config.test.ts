import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'

describe('loadConfig', () => {
  it('uses defaults when nothing is set', () => {
    expect(loadConfig({})).toMatchObject({
      PORT: 3000,
      HOST: '0.0.0.0',
      LOG_LEVEL: 'info',
    })
  })

  it('reports every invalid setting at once', () => {
    expect(() => loadConfig({ PORT: 'abc', LOG_LEVEL: 'loud', ADMIN_TOKEN: 'short' })).toThrow(
      /PORT[\s\S]*LOG_LEVEL[\s\S]*ADMIN_TOKEN/,
    )
  })
})
