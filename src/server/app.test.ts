// src/server/app.test.ts
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../db/client.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import { createRegistry } from '../llm/registry.js'
import type { StreamChunk } from '../shared/types/llm.js'
import { createApp } from './app.js'
import { createServerContext } from './context.js'

function mockChatStream(): AsyncGenerator<StreamChunk> {
  return (async function* (): AsyncGenerator<StreamChunk> {
    yield { _tag: 'text', text: 'response' }
    yield { _tag: 'done' }
  })()
}

let dbHandle: DB
let prevHome: string | undefined
beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome
  prevHome = undefined
})

async function setupApp() {
  const db = dbHandle
  const cwd = mkdtempSync(join(tmpdir(), 'c0de-app-'))
  // 隔离全局配置：HOME 指向空目录，避免用户 ~/.c0de/config.json 的 auto
  // 渗入项目信任门禁（否则完整聊天流程会因全局 auto + 未信任项目被 409 拦截）。
  prevHome = process.env.HOME
  process.env.HOME = cwd
  const ctx = createServerContext({
    db,
    llmRegistry: createRegistry(),
    cwd,
    chatStream: mockChatStream,
  })
  return { app: createApp(ctx, { webRoot: cwd }), ctx, cwd }
}

describe('createApp (integration)', () => {
  it('GET / 返回服务信息', async () => {
    const { app } = await setupApp()
    const res = await app.request('/')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      name: string
      endpoints: string[]
    }
    expect(body.name).toBe('c0de-agent')
    expect(body.endpoints).toContain('/api/health')
  })

  it('存在 dist-web 时根路径返回前端 index.html，深链回退 SPA', async () => {
    const { ctx, cwd } = await setupApp()
    const webRoot = join(cwd, 'web-dist')
    mkdirSync(webRoot, { recursive: true })
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><div id="root"></div>')
    const app = createApp(ctx, { webRoot })

    const root = await app.request('/')
    expect(root.status).toBe(200)
    expect(root.headers.get('content-type')).toContain('text/html')
    expect(await root.text()).toContain('id="root"')

    // 前端 history 路由深链刷新：未匹配 GET 回退 index.html（而非 404）。
    const deepLink = await app.request('/chat/whatever')
    expect(deepLink.status).toBe(200)
    expect(await deepLink.text()).toContain('id="root"')

    // API 路由优先于 SPA 回退，不被 index.html 吞掉。
    const health = await app.request('/api/health')
    expect(health.status).toBe(200)
    expect(health.headers.get('content-type')).toContain('application/json')
  })

  it('GET /api/health 健康检查', async () => {
    const { app } = await setupApp()
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { status: string }
    expect(body.status).toBe('ok')
  })

  it('完整聊天流程：创建会话 → 发送消息 → 接收 SSE', async () => {
    const { app, ctx, cwd } = await setupApp()
    // P2 修复：POST /api/sessions 强制 projectId——经 directory 解析项目后创建
    const { fromDirectory } = await import('../project/index.js')
    const project = await fromDirectory(ctx.db, cwd)

    // 创建会话
    const createRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Integration Test', projectId: project.id }),
    })
    expect(createRes.status).toBe(201)
    const session = (await createRes.json()) as { id: string }

    // 发送消息（SSE）
    const chatRes = await app.request('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'Hello' }),
    })
    expect(chatRes.status).toBe(200)
    expect(chatRes.headers.get('content-type')).toContain('text/event-stream')
    const text = await chatRes.text()
    expect(text).toContain('text_delta')
    expect(text).toContain('done')
  })

  it('GET /api/tools 列出工具', async () => {
    const { app } = await setupApp()
    const res = await app.request('/api/tools')
    expect(res.status).toBe(200)
    const tools = (await res.json()) as unknown[]
    expect(tools.length).toBeGreaterThan(0)
  })

  it('GET /api/config 返回配置', async () => {
    const { app } = await setupApp()
    const res = await app.request('/api/config')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { config: { defaultProvider: string } }
    expect(body.config.defaultProvider).toBeDefined()
  })

  it('GET /api/files 列出文件', async () => {
    const { app, cwd } = await setupApp()
    writeFileSync(join(cwd, 'test.txt'), 'content')
    const res = await app.request('/api/files')
    expect(res.status).toBe(200)
    const files = (await res.json()) as { name: string }[]
    expect(files.some((f) => f.name === 'test.txt')).toBe(true)
  })

  it('未处理路由返回 404', async () => {
    const { app } = await setupApp()
    const res = await app.request('/api/nonexistent')
    expect(res.status).toBe(404)
  })
})
