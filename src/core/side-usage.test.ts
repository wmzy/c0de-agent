import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DB } from '../db/client.js'
import { usageEvents } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import { DEFAULT_CONFIG } from './config.js'
import { buildRegistryFromConfig } from './provider-registry.js'
import { createLlmUsageListener } from './side-usage.js'

let dbHandle: DB

beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
})

/** 带配置价目的 registry：p/m 每 1k input $1、每 1k output $2。 */
function pricedRegistry() {
  return buildRegistryFromConfig({
    ...DEFAULT_CONFIG,
    providers: [
      {
        name: 'p',
        protocol: 'openai',
        apiKey: 'k',
        baseURL: 'https://demo.example/v1',
        models: { m: { costPer1kInput: 1, costPer1kOutput: 2 } },
      },
    ],
  })
}

describe('createLlmUsageListener', () => {
  it('无持久库（测试/预览上下文）→ undefined，调用方零开销', () => {
    expect(
      createLlmUsageListener({ registry: pricedRegistry(), domain: 'advisor' }),
    ).toBeUndefined()
  })

  it('写入 usage_events：成本按配置价目计算，会话/项目归属保留', async () => {
    const listener = createLlmUsageListener({
      db: dbHandle,
      sessionId: null,
      projectId: 'proj-1',
      registry: pricedRegistry(),
      domain: 'advisor',
    })
    expect(listener).toBeDefined()
    listener?.({ provider: 'p', model: 'm', inputTokens: 1000, outputTokens: 500 })

    await vi.waitFor(async () => {
      const rows = await dbHandle.db.select().from(usageEvents)
      expect(rows).toHaveLength(1)
      const row = rows[0]
      expect(row?.provider).toBe('p')
      expect(row?.model).toBe('m')
      expect(row?.inputTokens).toBe(1000)
      expect(row?.outputTokens).toBe(500)
      expect(row?.projectId).toBe('proj-1')
      // 1000/1000*1 + 500/1000*2 = $2
      expect(row?.cost).toBeCloseTo(2, 6)
    })
  })

  it('provider 未注册 → cost=null（价格未知），行仍入账', async () => {
    const listener = createLlmUsageListener({
      db: dbHandle,
      registry: buildRegistryFromConfig({ ...DEFAULT_CONFIG, providers: [] }),
      domain: 'memory',
    })
    listener?.({ provider: 'missing', model: 'nope', inputTokens: 10, outputTokens: 5 })

    await vi.waitFor(async () => {
      const rows = await dbHandle.db.select().from(usageEvents)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.cost).toBeNull()
      expect(rows[0]?.inputTokens).toBe(10)
    })
  })
})
