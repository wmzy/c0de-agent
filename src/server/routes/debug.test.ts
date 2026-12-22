import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { testConfig } from '../../core/test-utils.js'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createServerContext } from '../context.js'
import { createDebugRoute } from './debug.js'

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

describe('GET /api/debug/bundle', () => {
  it('returns redacted config, recent scrubbed logs, schema and env info', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'debug-bundle-'))
    const previous = process.env.C0DE_DB_DIR
    process.env.C0DE_DB_DIR = dir
    try {
      const logDir = join(dir, 'logs')
      mkdirSync(logDir, { recursive: true })
      const lines = Array.from({ length: 250 }, (_, i) => `line-${i + 1}`)
      lines.push(`leaked Bearer ${'a'.repeat(12)}`)
      writeFileSync(join(logDir, 'c0de.2026-12-23.log'), lines.join('\n'), 'utf-8')

      const config = testConfig({
        providers: [
          {
            name: 'demo',
            protocol: 'openai',
            apiKey: 'sk-super-secret-value-1234567890',
            baseURL: 'https://demo/v1',
          },
        ],
      })
      const ctx = createServerContext({ db: dbHandle, llmRegistry: {} as never, config })
      const app = createDebugRoute(ctx)

      const res = await app.request('/bundle')
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        version: string
        platform: string
        node: string
        dataDir: string
        schema: { tables: string[] }
        config: { providers: Array<{ apiKey: string }> }
        logs: string[]
      }
      expect(body.version).toBeTruthy()
      expect(body.platform).toBe(process.platform)
      expect(body.node).toBe(process.version)
      expect(body.dataDir).toBe(dir)
      expect(body.schema.tables).toContain('sessions')
      expect(body.config.providers[0]?.apiKey).toContain('****')
      expect(JSON.stringify(body)).not.toContain('sk-super-secret-value-1234567890')
      expect(body.logs).toHaveLength(200)
      expect(body.logs[0]).toBe('line-52')
      expect(body.logs.join('\n')).not.toContain(`Bearer ${'a'.repeat(12)}`)
      expect(body.logs.join('\n')).toContain('[REDACTED:bearer]')
    } finally {
      if (previous === undefined) delete process.env.C0DE_DB_DIR
      else process.env.C0DE_DB_DIR = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('works when log directory is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'debug-bundle-nolog-'))
    const previous = process.env.C0DE_DB_DIR
    process.env.C0DE_DB_DIR = dir
    try {
      const ctx = createServerContext({ db: dbHandle, llmRegistry: {} as never })
      const app = createDebugRoute(ctx)
      const res = await app.request('/bundle')
      expect(res.status).toBe(200)
      const body = (await res.json()) as { logs: string[] }
      expect(body.logs).toEqual([])
    } finally {
      if (previous === undefined) delete process.env.C0DE_DB_DIR
      else process.env.C0DE_DB_DIR = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
