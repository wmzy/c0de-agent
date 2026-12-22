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

    const deepLink = await app.request('/chat/whatever')
    expect(deepLink.status).toBe(200)
    expect(await deepLink.text()).toContain('id="root"')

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
    const { fromDirectory } = await import('../project/index.js')
    const project = await fromDirectory(ctx.db, cwd)

    const createRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Integration Test', projectId: project.id }),
    })
    expect(createRes.status).toBe(201)
    const session = (await createRes.json()) as { id: string }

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

  it('正常请求响应携带 x-request-id（透传客户端传入值）', async () => {
    const { app } = await setupApp()
    const res = await app.request('/api/health')
    expect(res.headers.get('x-request-id')).toBeTruthy()

    const echoed = await app.request('/api/health', {
      headers: { 'x-request-id': 'client-req-1' },
    })
    expect(echoed.headers.get('x-request-id')).toBe('client-req-1')
  })

  it('未处理异常返回 500 通用文案且不泄露内部错误，响应带 x-request-id', async () => {
    const { app } = await setupApp()
    app.get('/api/boom', () => {
      throw new Error('secret internal detail')
    })
    const res = await app.request('/api/boom')
    expect(res.status).toBe(500)
    expect(res.headers.get('x-request-id')).toBeTruthy()
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('INTERNAL')
    expect(body.error.message).toBe('Internal server error')
    expect(JSON.stringify(body)).not.toContain('secret internal detail')
  })
})
