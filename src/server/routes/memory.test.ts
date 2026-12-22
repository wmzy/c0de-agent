import { mkdtempSync, rmSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { testConfig } from '../../core/test-utils.js'
import type { DB } from '../../db/client.js'
import { projects } from '../../db/schema.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import type { SharpshooterBackend } from '../../memory/backend.js'
import { clearBank, memoryFilePath, writeState } from '../../memory/storage.js'
import { createServerContext } from '../context.js'
import { createMemoryRoute } from './memory.js'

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

const PROJECT_ID = 'memory-route-project'

async function setup(root: string, cwd: string) {
  const db = dbHandle
  await db.db.insert(projects).values({ id: PROJECT_ID, worktree: cwd })
  const runConsolidationNow = vi.fn(async () => ({ ran: true, reason: 'forced' as const }))
  const clearMemory = vi.fn(async (target: string) => {
    await clearBank(root, target)
  })
  const memoryBackend = {
    memoriesRoot: root,
    runConsolidationNow,
    clearMemory,
  } as unknown as SharpshooterBackend
  const config = testConfig({
    memory: {
      backend: 'sharpshooter',
      sharpshooter: {
        intervalMinutes: 5,
        minPromptLength: 16,
        injectionTokenLimit: 15000,
        maxFileLines: 120,
      },
    },
  })
  const ctx = createServerContext({
    db,
    llmRegistry: {} as never,
    config,
  })
  ctx.memoryBackend = memoryBackend
  const app = createMemoryRoute(ctx)
  return { app, runConsolidationNow, clearMemory }
}

describe('memory routes', () => {
  it('GET lists memory files, token estimate, state and queue depth', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-route-root-'))
    const cwd = mkdtempSync(join(tmpdir(), 'memory-route-project-'))
    try {
      const { app } = await setup(root, cwd)
      const arch = memoryFilePath(root, cwd, 'architecture.md')
      await fs.mkdir(join(arch, '..'), { recursive: true })
      await fs.writeFile(arch, 'Use one writer\n', 'utf-8')
      await writeState(root, cwd, {
        v: 1,
        lastConsolidatedAt: 1770000000000,
        lastResult: { at: 1770000000000, sessions: 2, deltas: 3, model: 'demo-model' },
      })

      const res = await app.request(`/${PROJECT_ID}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        configured: boolean
        canConsolidate: boolean
        injectionTokenLimit: number
        totalTokens: number
        lastConsolidatedAt: number
        files: Array<{ name: string; content: string; tokens: number }>
      }
      expect(body.configured).toBe(true)
      expect(body.canConsolidate).toBe(true)
      expect(body.injectionTokenLimit).toBe(15000)
      expect(body.lastConsolidatedAt).toBe(1770000000000)
      expect(body.totalTokens).toBeGreaterThan(0)
      const file = body.files.find((f) => f.name === 'architecture.md')
      expect(file?.content).toBe('Use one writer')
      expect(file?.tokens).toBeGreaterThan(0)
      expect(body.files.map((f) => f.name)).toContain('learned.md')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('POST consolidate invokes backend and DELETE clears bank', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-route-root-'))
    const cwd = mkdtempSync(join(tmpdir(), 'memory-route-project-'))
    try {
      const { app, runConsolidationNow, clearMemory } = await setup(root, cwd)
      const arch = memoryFilePath(root, cwd, 'architecture.md')
      await fs.mkdir(join(arch, '..'), { recursive: true })
      await fs.writeFile(arch, 'remember me\n', 'utf-8')

      const post = await app.request(`/${PROJECT_ID}/consolidate`, { method: 'POST' })
      expect(post.status).toBe(200)
      expect(await post.json()).toEqual({ result: { ran: true, reason: 'forced' } })
      expect(runConsolidationNow).toHaveBeenCalledWith(cwd)

      const del = await app.request(`/${PROJECT_ID}`, { method: 'DELETE' })
      expect(del.status).toBe(200)
      expect(clearMemory).toHaveBeenCalledWith(cwd)
      expect(await fs.readFile(arch, 'utf-8').catch(() => null)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('POST consolidate returns MEMORY_DISABLED without backend and 404 for unknown project', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-route-root-'))
    const cwd = mkdtempSync(join(tmpdir(), 'memory-route-project-'))
    try {
      const db = dbHandle
      await db.db.insert(projects).values({ id: PROJECT_ID, worktree: cwd })
      const ctx = createServerContext({ db, llmRegistry: {} as never })
      const app = createMemoryRoute(ctx)
      const post = await app.request(`/${PROJECT_ID}/consolidate`, { method: 'POST' })
      expect(post.status).toBe(400)
      const body = (await post.json()) as { error?: { code?: string } }
      expect(body.error?.code).toBe('MEMORY_DISABLED')
      const missing = await app.request('/00000000-0000-4000-8000-000000000000')
      expect(missing.status).toBe(404)
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
