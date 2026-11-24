import { describe, expect, it } from 'vitest'
import type { DBConfig, DBDriver } from './types.js'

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

describe('DBDriver', () => {
  it('仅支持 pglite（单写者嵌入式库）', () => {
    const drivers: DBDriver[] = ['pglite']
    expect(drivers).toHaveLength(1)
  })
})
