import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import { resolveGlobalConfigDir } from '../../core/config.js'
import { LEARNED_FILE } from '../../memory/learn.js'
import { resolveMemorySettings } from '../../memory/settings.js'
import { clearBank, memoryFilePath, queueDepth, readState } from '../../memory/storage.js'
import { SHARPSHOOTER_MEMORY_FILES } from '../../memory/types.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { getProjectOr404 } from '../util/project-guard.js'

function approxTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

async function readMemoryFileSafe(path: string): Promise<string> {
  return fs
    .readFile(path, 'utf-8')
    .then((text) => text.trim())
    .catch(() => '')
}

function createMemoryRoute(ctx: ServerContext) {
  const app = new Hono()
  const memoriesRoot = (): string =>
    ctx.memoryBackend?.memoriesRoot ?? join(resolveGlobalConfigDir(), 'memories')

  app.get('/:projectId', async (c) => {
    const found = await getProjectOr404(ctx.db, c, c.req.param('projectId'))
    if (!found.ok) return found.response
    const cwd = found.project.worktree
    const root = memoriesRoot()
    const settings = resolveMemorySettings(ctx.config)
    const fileNames: string[] = [...SHARPSHOOTER_MEMORY_FILES, LEARNED_FILE]
    const files = []
    for (const name of fileNames) {
      const content = await readMemoryFileSafe(memoryFilePath(root, cwd, name))
      files.push({ name, content, tokens: approxTokens(content) })
    }
    const state = readState(root, cwd)
    const queue = await queueDepth(root, cwd)
    return c.json({
      projectId: found.project.id,
      cwd,
      configured: settings.backend === 'sharpshooter',
      canConsolidate: Boolean(ctx.memoryBackend),
      injectionTokenLimit: settings.sharpshooter.injectionTokenLimit,
      totalTokens: files.reduce((sum, file) => sum + file.tokens, 0),
      queueDepth: queue,
      lastConsolidatedAt: state.lastConsolidatedAt,
      ...(state.lastResult ? { lastResult: state.lastResult } : {}),
      ...(state.lastError ? { lastError: state.lastError } : {}),
      files,
    })
  })

  app.post('/:projectId/consolidate', async (c) => {
    const found = await getProjectOr404(ctx.db, c, c.req.param('projectId'))
    if (!found.ok) return found.response
    if (!ctx.memoryBackend) {
      return apiError(
        c,
        400,
        'MEMORY_DISABLED',
        'Memory backend is not enabled (set memory.backend to "sharpshooter")',
      )
    }
    const result = await ctx.memoryBackend.runConsolidationNow(found.project.worktree)
    return c.json({ result })
  })

  app.delete('/:projectId', async (c) => {
    const found = await getProjectOr404(ctx.db, c, c.req.param('projectId'))
    if (!found.ok) return found.response
    const cwd = found.project.worktree
    if (ctx.memoryBackend) await ctx.memoryBackend.clearMemory(cwd)
    else await clearBank(memoriesRoot(), cwd)
    return c.json({ ok: true })
  })

  return app
}

export { approxTokens, createMemoryRoute }
