import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../../db/client.js'
import { sessions } from '../../db/schema.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import { createServerContext } from '../context.js'
import { createPermissionsRoute } from './permissions.js'

let dbHandle: DB
let tmpHome: string | undefined
const originalHome = process.env.HOME

beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
  if (tmpHome) {
    const { rmSync } = await import('node:fs')
    rmSync(tmpHome, { recursive: true, force: true })
    tmpHome = undefined
  }
  process.env.HOME = originalHome
})

async function setup() {
  const db = dbHandle
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  tmpHome = mkdtempSync(join(tmpdir(), 'c0de-perm-home-'))
  process.env.HOME = tmpHome
  const ctx = createServerContext({ db, llmRegistry: createRegistry() })
  const app = createPermissionsRoute(ctx)
  return { app, ctx }
}

function putMode(app: ReturnType<typeof createPermissionsRoute>, mode: unknown) {
  return app.request('/', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  })
}

describe('permissions route', () => {
  it('GET / 返回默认 default 模式', async () => {
    const { app } = await setup()
    const res = await app.request('/')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ mode: 'default' })
  })

  it('PUT / 切换到 auto', async () => {
    const { app } = await setup()
    const res = await putMode(app, 'auto')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ mode: 'auto' })
  })

  it('PUT / 非法 mode 返回 400', async () => {
    const { app } = await setup()
    const res = await putMode(app, 'yolo')
    expect(res.status).toBe(400)
  })

  it('P3-11：PUT /:sessionId 对不存在的会话返回 404（此前静默成功）', async () => {
    const { app, ctx } = await setup()
    const res = await app.request('/00000000-0000-4000-8000-000000000000', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'auto' }),
    })
    expect(res.status).toBe(404)
    expect(ctx.sessionPermissionModes.has('00000000-0000-4000-8000-000000000000')).toBe(false)
  })

  it('PUT /:sessionId 非 UUID 路径参数 → 404（不得击穿 PG 22P02 的 500）', async () => {
    const { app, ctx } = await setup()
    const res = await app.request('/not-a-uuid', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'auto' }),
    })
    expect(res.status).toBe(404)
    expect(ctx.sessionPermissionModes.has('not-a-uuid')).toBe(false)
  })

  it('PUT / 空 body 返回 400', async () => {
    const { app } = await setup()
    const res = await app.request('/', { method: 'PUT' })
    expect(res.status).toBe(400)
  })

  it('PUT / 后续 GET 反映新值（运行时切换生效）', async () => {
    const { app } = await setup()
    await putMode(app, 'auto')
    const res = await app.request('/')
    expect(await res.json()).toEqual({ mode: 'auto' })
  })

  it('PUT / 持久化到 global 作用域 config.permission.defaultMode（重启后仍生效）', async () => {
    const { app } = await setup()
    const res = await putMode(app, 'auto')
    expect(res.status).toBe(200)
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const saved = JSON.parse(
      readFileSync(join(tmpHome ?? '', '.c0de', 'config.json'), 'utf-8'),
    ) as { permission?: { defaultMode?: string } }
    expect(saved.permission?.defaultMode).toBe('auto')
    expect(Object.keys(saved)).toEqual(['permission'])
  })

  it('POST /:sessionId/always-allow 追加白名单并持久化到 metadata', async () => {
    const { app, ctx } = await setup()
    const [row] = await ctx.db.db
      .insert(sessions)
      .values({ title: 's' })
      .returning({ id: sessions.id })
    const sid = row?.id ?? ''
    const res = await app.request(`/${sid}/always-allow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'bash' }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ alwaysAllow: ['bash'] })
    const getRes = await app.request(`/${sid}`)
    const state = (await getRes.json()) as { mode: string; alwaysAllow: string[] }
    expect(state.alwaysAllow).toEqual(['bash'])
    const [after] = await ctx.db.db
      .select({ metadata: sessions.metadata })
      .from(sessions)
      .where(eq(sessions.id, sid))
    expect((after?.metadata as { alwaysAllow?: string[] })?.alwaysAllow).toEqual(['bash'])
  })

  it('DELETE /:sessionId/always-allow/:tool 移除白名单', async () => {
    const { app, ctx } = await setup()
    const [row] = await ctx.db.db
      .insert(sessions)
      .values({ title: 's' })
      .returning({ id: sessions.id })
    const sid = row?.id ?? ''
    await app.request(`/${sid}/always-allow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'bash' }),
    })
    await app.request(`/${sid}/always-allow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'edit' }),
    })
    const res = await app.request(`/${sid}/always-allow/bash`, { method: 'DELETE' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ alwaysAllow: ['edit'] })
  })

  it('POST /:sessionId/always-allow 空 tool 返回 400', async () => {
    const { app, ctx } = await setup()
    const [row] = await ctx.db.db
      .insert(sessions)
      .values({ title: 's' })
      .returning({ id: sessions.id })
    const res = await app.request(`/${row?.id ?? ''}/always-allow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(res.status).toBe(400)
  })

  it('POST /:sessionId/always-allow 非 UUID → 404（不得击穿 PG 22P02 的 500）', async () => {
    const { app, ctx } = await setup()
    const res = await app.request('/not-a-uuid/always-allow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'bash' }),
    })
    expect(res.status).toBe(404)
    expect(ctx.sessionAlwaysAllow.has('not-a-uuid')).toBe(false)
  })

  it('POST /:sessionId/always-allow 会话不存在 → 404（不得污染内存 Map 且谎报成功）', async () => {
    const { app, ctx } = await setup()
    const missing = '00000000-0000-4000-8000-000000000000'
    const res = await app.request(`/${missing}/always-allow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'bash' }),
    })
    expect(res.status).toBe(404)
    expect(ctx.sessionAlwaysAllow.has(missing)).toBe(false)
  })

  it('GET /:sessionId/pending 返回会话挂起的权限请求（P1 重挂弹窗）', async () => {
    const { app, ctx } = await setup()
    const sid = 'session-pending-1'
    const emptyRes = await app.request(`/${sid}/pending`)
    expect(emptyRes.status).toBe(200)
    expect(await emptyRes.json()).toEqual({ pending: null })

    ctx.permissionStore.register('tc-pending-1', {
      request: {
        toolCallId: 'tc-pending-1',
        tool: 'bash',
        input: { command: 'echo hi' },
        sessionId: sid,
      },
      resolve: () => {},
    })
    const res = await app.request(`/${sid}/pending`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      pending: { toolCallId: string; tool: string; sessionId?: string } | null
    }
    expect(body.pending?.toolCallId).toBe('tc-pending-1')
    expect(body.pending?.tool).toBe('bash')
    expect(body.pending?.sessionId).toBe(sid)

    const otherRes = await app.request('/other-session/pending')
    expect(((await otherRes.json()) as { pending: unknown }).pending).toBeNull()
  })

  it('GET/PUT /:sessionId 读取与持久化 sessionMode（plan 模式）', async () => {
    const { app, ctx } = await setup()
    const [row] = await ctx.db.db
      .insert(sessions)
      .values({ title: 'plan-session' })
      .returning({ id: sessions.id })
    const sid = row?.id ?? ''

    const initial = await app.request(`/${sid}`)
    expect(initial.status).toBe(200)
    expect(await initial.json()).toMatchObject({ sessionMode: 'normal' })

    const put = await app.request(`/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionMode: 'plan' }),
    })
    expect(put.status).toBe(200)
    expect(await put.json()).toMatchObject({ mode: 'default', sessionMode: 'plan' })
    expect(ctx.sessionModes.get(sid)).toBe('plan')

    const get = await app.request(`/${sid}`)
    expect(await get.json()).toMatchObject({ sessionMode: 'plan' })

    const [after] = await ctx.db.db
      .select({ metadata: sessions.metadata })
      .from(sessions)
      .where(eq(sessions.id, sid))
    expect((after?.metadata as { sessionMode?: string })?.sessionMode).toBe('plan')

    const invalid = await app.request(`/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionMode: 'yolo' }),
    })
    expect(invalid.status).toBe(400)
  })

  it('PUT /:sessionId 空 body 返回 400 且不误删已有 permissionMode', async () => {
    const { app, ctx } = await setup()
    const [row] = await ctx.db.db
      .insert(sessions)
      .values({ title: 's' })
      .returning({ id: sessions.id })
    const sid = row?.id ?? ''
    await app.request(`/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'auto' }),
    })
    const empty = await app.request(`/${sid}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(empty.status).toBe(400)
    expect(ctx.sessionPermissionModes.get(sid)).toBe('auto')
  })
})
