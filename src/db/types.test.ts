import { describe, expect, it } from 'vitest'
import type { DBConfig } from './types.js'

describe('DBConfig', () => {
  it('creates a pglite config with dataDir', () => {
    const config: DBConfig = { driver: 'pglite', dataDir: '/home/user/.c0de/data' }
    expect(config.driver).toBe('pglite')
  })

  it('creates a pglite config without dataDir (in-memory)', () => {
    const config: DBConfig = { driver: 'pglite' }
    expect(config.driver).toBe('pglite')
  })
})
