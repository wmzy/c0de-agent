import { chmodSync, mkdirSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import { createServerContext } from '../context.js'
import { createFilesystemRoute, searchDirectories } from './filesystem.js'

let dbHandle: DB
let tempDir: string

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'fs-test-'))
  await mkdir(join(tempDir, 'project-a'), { recursive: true })
  await mkdir(join(tempDir, 'project-b'), { recursive: true })
  await mkdir(join(tempDir, '.hidden'), { recursive: true })
})

beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
  await rm(tempDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

async function setup(cwd?: string) {
  const db = dbHandle
  const ctx = createServerContext({ db, llmRegistry: createRegistry(), cwd })
  const app = createFilesystemRoute(ctx)
  return { app, ctx }
}

describe('filesystem route', () => {
  it('GET /browse returns subdirectories of given path', async () => {
    const { app } = await setup()
    const res = await app.request(`/browse?path=${encodeURIComponent(tempDir)}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      path: string
      directories: { name: string; path: string }[]
    }
    expect(body.path).toBe(tempDir)
    const names = body.directories.map((d) => d.name)
    expect(names).toContain('project-a')
    expect(names).toContain('project-b')
    expect(names).not.toContain('.hidden')
  })

  it('GET /browse excludes hidden directories', async () => {
    const { app } = await setup()
    const res = await app.request(`/browse?path=${encodeURIComponent(tempDir)}`)
    const body = (await res.json()) as { directories: { name: string }[] }
    expect(body.directories.every((d) => !d.name.startsWith('.'))).toBe(true)
  })

  it('GET /browse 对不存在的路径报 404 而不是伪装成空目录', async () => {
    const { app } = await setup()
    const res = await app.request(`/browse?path=${encodeURIComponent(join(tempDir, 'nope'))}`)
    expect(res.status).toBe(404)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('PATH_NOT_FOUND')
    expect(body.error.message).toContain('nope')
  })

  it('GET /browse 对无权限的路径报 403（错误原因透给调用方）', async () => {
    const { app } = await setup()
    const locked = join(tempDir, 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o000)
    try {
      const res = await app.request(`/browse?path=${encodeURIComponent(locked)}`)
      if (process.getuid?.() === 0) return
      expect(res.status).toBe(403)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe('PATH_FORBIDDEN')
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  it('GET /browse expands ~ to home directory', async () => {
    const { app } = await setup()
    const res = await app.request('/browse?path=~')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { path: string; directories: { name: string }[] }
    expect(body.path).not.toBe('~')
    expect(body.path.startsWith('/')).toBe(true)
  })

  it('GET /browse empty path returns home directory', async () => {
    const { app } = await setup()
    const res = await app.request('/browse')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { path: string }
    expect(body.path.startsWith('/')).toBe(true)
  })

  it('GET /browse returns sorted directories', async () => {
    const { app } = await setup()
    const res = await app.request(`/browse?path=${encodeURIComponent(tempDir)}`)
    const body = (await res.json()) as { directories: { name: string }[] }
    const names = body.directories.map((d) => d.name)
    const sorted = [...names].sort()
    expect(names).toEqual(sorted)
  })

  it('GET /home returns home path', async () => {
    const { app } = await setup()
    const res = await app.request('/home')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { path: string }
    expect(body.path.startsWith('/')).toBe(true)
  })

  it('GET /search recursively matches deep directories', async () => {
    await mkdir(join(tempDir, 'project-a', 'src', 'deep', 'nested'), { recursive: true })
    const { app } = await setup()
    const res = await app.request(
      `/search?directory=${encodeURIComponent(tempDir)}&q=${encodeURIComponent('nested')}`,
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { items: string[] }
    expect(body.items.some((p) => p.includes('nested'))).toBe(true)
    expect(body.items.some((p) => p.includes('src/deep/nested'))).toBe(true)
  })

  it('GET /search only returns directories and skips node_modules/.git/hidden', async () => {
    await mkdir(join(tempDir, 'project-a', 'node_modules', 'pkg'), { recursive: true })
    await mkdir(join(tempDir, 'project-a', '.git', 'refs'), { recursive: true })
    await mkdir(join(tempDir, 'project-a', 'src', 'real'), { recursive: true })
    const { app } = await setup()
    const res = await app.request(`/search?directory=${encodeURIComponent(tempDir)}&q=src`)
    const body = (await res.json()) as { items: string[] }
    expect(body.items.some((p) => p.includes('real'))).toBe(true)
    expect(body.items.every((p) => !p.includes('node_modules'))).toBe(true)
    expect(body.items.every((p) => !p.includes('.git'))).toBe(true)
  })

  it('GET /search respects limit', async () => {
    for (const name of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) {
      await mkdir(join(tempDir, 'project-a', name), { recursive: true })
    }
    const { app } = await setup()
    const res = await app.request(`/search?directory=${encodeURIComponent(tempDir)}&q=d&limit=3`)
    const body = (await res.json()) as { items: string[] }
    expect(body.items.length).toBeLessThanOrEqual(3)
  })

  it('GET /search rejects garbage limit instead of honoring its digits', async () => {
    for (const name of ['zz1', 'zz2', 'zz3', 'zz4']) {
      await mkdir(join(tempDir, 'project-a', name), { recursive: true })
    }
    const { app } = await setup()
    const res = await app.request(
      `/search?directory=${encodeURIComponent(tempDir)}&q=zz&limit=2abc`,
    )
    const body = (await res.json()) as { items: string[] }
    expect(body.items.length).toBe(4)
  })

  it('GET /search with empty query returns top-level directories', async () => {
    const { app } = await setup()
    const res = await app.request(`/search?directory=${encodeURIComponent(tempDir)}&q=`)
    const body = (await res.json()) as { items: string[] }
    const names = body.items
    expect(names).toContain('project-a')
    expect(names).toContain('project-b')
    expect(names.every((n) => !n.startsWith('.'))).toBe(true)
  })
})

describe('searchDirectories 深度上限', () => {
  it('maxDepth=N 只收集到第 N 层目录', async () => {
    const root = join(tempDir, 'deep')
    await mkdir(join(root, 'a/b/c'), { recursive: true })
    expect((await searchDirectories(root, '', 50, 1)).sort()).toEqual(['a'])
    expect((await searchDirectories(root, '', 50, 2)).sort()).toEqual(['a', 'a/b'])
    expect((await searchDirectories(root, '', 50, 3)).sort()).toEqual(['a', 'a/b', 'a/b/c'])
  })
})
