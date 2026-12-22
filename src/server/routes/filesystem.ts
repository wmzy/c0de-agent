import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { relative as relativePath, resolve as resolvePath } from 'node:path'
import { Hono } from 'hono'
import { IGNORED_DIR_NAMES } from '../../shared/utils/path.js'
import { errorMessage } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'

type DirEntry = {
  name: string
  path: string
}

async function listDirectories(dirPath: string): Promise<DirEntry[]> {
  const entries = await readdir(dirPath, { withFileTypes: true })
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => ({
      name: e.name,
      path: resolvePath(dirPath, e.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return dirs
}

async function searchDirectories(
  directory: string,
  query: string,
  limit = 50,
  maxDepth = 5,
): Promise<string[]> {
  const base = directory
  const lowerQuery = query.toLowerCase()
  const results: string[] = []

  async function walk(dir: string, depth: number): Promise<void> {
    if (results.length >= limit || depth >= maxDepth) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (results.length >= limit) return
      if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORED_DIR_NAMES.has(entry.name))
        continue
      const fullPath = resolvePath(dir, entry.name)
      const relPath = relativePath(base, fullPath)
      if (!lowerQuery || relPath.toLowerCase().includes(lowerQuery)) {
        results.push(relPath)
        if (results.length >= limit) return
      }
      await walk(fullPath, depth + 1)
    }
  }

  await walk(base, 0)
  return results.slice(0, limit)
}

function expandPath(input: string): string {
  if (!input || input === '~') return homedir()
  if (input.startsWith('~/')) return resolvePath(homedir(), input.slice(2))
  return resolvePath(input)
}

function createFilesystemRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.get('/browse', async (c) => {
    const rawPath = c.req.query('path') ?? ''
    const target = expandPath(rawPath)
    void ctx
    try {
      const dirs = await listDirectories(target)
      return c.json({ path: target, directories: dirs })
    } catch (err) {
      const errno = (err as NodeJS.ErrnoException | null)?.code
      if (errno === 'ENOENT' || errno === 'ENOTDIR') {
        return apiError(c, 404, 'PATH_NOT_FOUND', `目录不存在或已被删除：${target}`)
      }
      if (errno === 'EACCES' || errno === 'EPERM') {
        return apiError(c, 403, 'PATH_FORBIDDEN', `没有权限读取该目录：${target}`)
      }
      return apiError(c, 500, 'BROWSE_FAILED', `读取目录失败：${errorMessage(err)}`)
    }
  })

  app.get('/search', async (c) => {
    const rawDir = c.req.query('directory') ?? ''
    const q = c.req.query('q') ?? ''
    const limitParam = c.req.query('limit') ?? ''
    const limitRaw = /^\d+$/.test(limitParam) ? Number(limitParam) : Number.NaN
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50
    const directory = expandPath(rawDir)
    const items = await searchDirectories(directory, q, limit)
    return c.json({ items })
  })

  app.get('/home', (c) => {
    return c.json({ path: homedir() })
  })

  return app
}

export { createFilesystemRoute, expandPath, listDirectories, searchDirectories }
