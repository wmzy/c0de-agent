import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../db/client.js'
import { projects, sessionEntries, sessions, usageEvents } from '../../db/schema.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import { fromDirectory } from '../../project/index.js'
import { archiveOriginalEntries } from '../../session/archive.js'
import { createSession, getSession, updateSessionLastRun } from '../../session/session.js'
import { listDeletedSessions } from '../../session/trash.js'
import type { Session } from '../../shared/types/message.js'
import { createServerContext } from '../context.js'
import type { APIErrorBody } from '../types.js'
import { createSessionRoute } from './session.js'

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

/** 测试默认项目 id（POST / 强制 projectId 后各用例共用）。 */
const TEST_PROJECT = 'session-test-project'

async function setup() {
  const db = dbHandle
  // POST / 现在强制 projectId（FK 指向 projects）——预置默认项目行供各用例使用。
  await db.db.insert(projects).values({ id: TEST_PROJECT, worktree: '/tmp/session-test' })
  const ctx = createServerContext({ db, llmRegistry: createRegistry() })
  const app = createSessionRoute(ctx)
  return { app, ctx, db }
}

describe('session route', () => {
  it('POST / creates session', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'My Session', projectId: TEST_PROJECT }),
    })
    expect(res.status).toBe(201)
    const session = (await res.json()) as Session
    expect(session.title).toBe('My Session')
    expect(session.id).toBeDefined()
    expect(session.parentId).toBeNull()
    expect(session.projectId).toBe(TEST_PROJECT)
  })

  it('POST / 接受 CLI 客户端标记（source=cli + agentType=print），默认列表不回显、?all=1 可见', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'cli-print',
        projectId: TEST_PROJECT,
        worktreePath: '/tmp/cli-print-cwd',
        source: 'cli',
        agentType: 'print',
      }),
    })
    expect(createRes.status).toBe(201)
    const created = (await createRes.json()) as Session
    expect(created.source).toBe('cli')
    expect(created.agentType).toBe('print')
    expect(created.worktreePath).toBe('/tmp/cli-print-cwd')

    const web = (await (await app.request('/')).json()) as Session[]
    expect(web.some((s) => s.id === created.id)).toBe(false)
    const all = (await (await app.request('/?all=1')).json()) as Session[]
    expect(all.some((s) => s.id === created.id)).toBe(true)
  })

  it('POST / 拒绝任意 agentType/source（只接受白名单值）', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'x',
        projectId: TEST_PROJECT,
        source: 'evil',
        agentType: 'workflow',
      }),
    })
    expect(res.status).toBe(201)
    const created = (await res.json()) as Session
    expect(created.source).toBeNull()
    expect(created.agentType).toBeNull()
  })

  it('POST / CLI 会话：目录未注册为项目 → 无归属会话，不替用户注册项目（与本地 getByDirectory 同口径）', async () => {
    const { app, db } = await setup()
    const cwd = mkdtempSync(join(tmpdir(), 'c0de-cli-unbound-'))
    try {
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'cli-print',
          worktreePath: cwd,
          source: 'cli',
          agentType: 'print',
        }),
      })
      expect(res.status).toBe(201)
      const created = (await res.json()) as Session
      expect(created.worktreePath).toBe(cwd)
      expect(created.projectId).toBeNull()
      // `cd ~ && c0de chat` 不得把目录变成侧栏项目：项目表只剩 setup 预置的那一行
      const rows = await db.db.select({ id: projects.id }).from(projects)
      expect(rows.map((r) => r.id)).toEqual([TEST_PROJECT])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('POST / CLI 会话：目录已注册为项目 → 绑定该项目，worktreePath 仍记录发起目录', async () => {
    const { app, db } = await setup()
    const dir = mkdtempSync(join(tmpdir(), 'c0de-cli-bound-'))
    try {
      const project = await fromDirectory(db, dir)
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'cli-print', worktreePath: dir, source: 'cli' }),
      })
      expect(res.status).toBe(201)
      const created = (await res.json()) as Session
      expect(created.projectId).toBe(project.id)
      expect(created.worktreePath).toBe(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('POST / CLI 会话缺 worktreePath 或非绝对路径 → 400 WORKTREE_PATH_REQUIRED', async () => {
    const { app } = await setup()
    for (const body of [
      { title: 'x', source: 'cli' },
      { title: 'x', source: 'cli', worktreePath: 'relative/dir' },
    ]) {
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(res.status).toBe(400)
      const err = (await res.json()) as APIErrorBody
      expect(err.error.code).toBe('WORKTREE_PATH_REQUIRED')
    }
  })

  it('POST / agentType=print 只对 source=cli 开放；非 CLI 会话不接受 worktreePath', async () => {
    const { app } = await setup()
    // 无 source=cli：print 被忽略（普通会话，不会被 30 天临时清理扫走）
    const plain = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x', projectId: TEST_PROJECT, agentType: 'print' }),
    })
    expect(plain.status).toBe(201)
    expect(((await plain.json()) as Session).agentType).toBeNull()
    // 非 CLI 会话的工作目录恒为项目 worktree
    const rejected = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x', projectId: TEST_PROJECT, worktreePath: '/tmp/x' }),
    })
    expect(rejected.status).toBe(400)
    expect(((await rejected.json()) as APIErrorBody).error.code).toBe('BAD_REQUEST')
  })

  it('POST / without projectId → 400 PROJECT_REQUIRED', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('PROJECT_REQUIRED')
  })

  it('POST / with non-existent projectId → 404 PROJECT_NOT_FOUND（不得 FK violation 500）', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Orphan', projectId: 'no-such-project' }),
    })
    expect(res.status).toBe(404)
    const body = (await res.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('PROJECT_NOT_FOUND')
  })

  it('POST / without title uses default', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: TEST_PROJECT }),
    })
    expect(res.status).toBe(201)
    const session = (await res.json()) as Session
    expect(session.title).toBe('New Session')
  })

  it('GET / lists all sessions', async () => {
    const { app } = await setup()
    await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'S1', projectId: TEST_PROJECT }),
    })
    await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'S2', projectId: TEST_PROJECT }),
    })
    const res = await app.request('/')
    expect(res.status).toBe(200)
    const sessions = (await res.json()) as Session[]
    expect(sessions).toHaveLength(2)
  })

  it('GET /:id returns session detail', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Detail', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    const res = await app.request(`/${created.id}`)
    expect(res.status).toBe(200)
    const session = (await res.json()) as Session
    expect(session.id).toBe(created.id)
  })

  it('GET /:id not found returns 404', async () => {
    const { app } = await setup()
    const res = await app.request('/nonexistent')
    expect(res.status).toBe(404)
    const body = (await res.json()) as APIErrorBody
    expect(body.error.code).toBe('NOT_FOUND')
  })

  it('DELETE /:id soft-deletes session (回收站保留)', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ToDelete', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    const delRes = await app.request(`/${created.id}`, { method: 'DELETE' })
    expect(delRes.status).toBe(204)
    // 软删除：详情与消息读取路径 404（删除=对常规读取不可见；元数据仅经 /deleted 可达）
    const getRes = await app.request(`/${created.id}`)
    expect(getRes.status).toBe(404)
    const msgRes = await app.request(`/${created.id}/messages`)
    expect(msgRes.status).toBe(404)
    const deletedRes = await app.request('/deleted')
    expect(deletedRes.status).toBe(200)
    const deleted = (await deletedRes.json()) as Session[]
    expect(deleted.some((s) => s.id === created.id)).toBe(true)

    // 恢复：回到活跃列表
    const restoreRes = await app.request(`/${created.id}/restore`, { method: 'POST' })
    expect(restoreRes.status).toBe(200)
    const afterRestore = await app.request('/deleted')
    const after = (await afterRestore.json()) as Session[]
    expect(after.some((s) => s.id === created.id)).toBe(false)
  })

  it('GET /deleted?orphan=1 返回项目删除后失去归属的会话（F1）', async () => {
    const { app, ctx } = await setup()
    const dir = mkdtempSync(join(tmpdir(), 'orphan-trash-'))
    try {
      const project = await fromDirectory(ctx.db, dir)
      const created = await createSession(ctx.db, 'Orphan', project.id)
      // 软删除后清空 projectId，模拟「删除项目 → FK set null」留下的孤儿
      await app.request(`/${created.id}`, { method: 'DELETE' })
      await ctx.db.db.update(sessions).set({ projectId: null }).where(eq(sessions.id, created.id))

      const orphanRes = await app.request('/deleted?orphan=1')
      expect(orphanRes.status).toBe(200)
      const orphans = (await orphanRes.json()) as Session[]
      expect(orphans.some((s) => s.id === created.id)).toBe(true)

      // 任一项目的回收站视图都不包含孤儿（此前正是不可见的根因）
      const scopedRes = await app.request(`/deleted?projectId=${encodeURIComponent(project.id)}`)
      const scoped = (await scopedRes.json()) as Session[]
      expect(scoped.some((s) => s.id === created.id)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('GET /:id/messages returns message list', async () => {
    const { app, ctx } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Msg', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await ctx.db.db.insert((await import('../../db/schema.js')).sessionEntries).values({
      sessionId: created.id,
      tag: 'message',
      role: 'user',
      content: [{ _tag: 'text', text: 'hello' }],
    })
    const res = await app.request(`/${created.id}/messages`)
    expect(res.status).toBe(200)
    const messages = (await res.json()) as Array<{ role: string }>
    expect(messages).toHaveLength(1)
    expect(messages[0]?.role).toBe('user')
  })

  it('POST /:id/fork branches session', async () => {
    const { app, ctx } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Original', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await ctx.db.db.insert((await import('../../db/schema.js')).sessionEntries).values({
      sessionId: created.id,
      tag: 'message',
      role: 'user',
      content: [{ _tag: 'text', text: 'msg1' }],
    })
    const forkRes = await app.request(`/${created.id}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageIndex: 0 }),
    })
    expect(forkRes.status).toBe(201)
    const forked = (await forkRes.json()) as Session
    expect(forked.parentId).toBe(created.id)
  })

  it('P3：回收站会话不可分支（404，防绕过回收站复活内容）', async () => {
    const { app, ctx } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'TrashMe', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await ctx.db.db.insert(sessionEntries).values({
      sessionId: created.id,
      tag: 'message',
      role: 'user',
      content: { _tag: 'text', text: 'hi' },
    })
    await ctx.db.db
      .update(sessions)
      .set({ deletedAt: new Date() })
      .where(eq(sessions.id, created.id))
    const res = await app.request(`/${created.id}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageIndex: 0 }),
    })
    expect(res.status).toBe(404)
    const body = (await res.json()) as APIErrorBody
    expect(body.error.code).toBe('NOT_FOUND')
  })

  it('POST /:id/fork 分支点越界 → 400 BRANCH_POINT_OUT_OF_RANGE（区别于会话不存在 404）', async () => {
    const { app, ctx } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Original', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await ctx.db.db.insert((await import('../../db/schema.js')).sessionEntries).values({
      sessionId: created.id,
      tag: 'message',
      role: 'user',
      content: [{ _tag: 'text', text: 'msg1' }],
    })
    // 会话存在但 messageIndex 超出条目数 → 400 透出越界语义（归 404 会误导排查）
    const res = await app.request(`/${created.id}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageIndex: 99 }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as APIErrorBody
    expect(body.error.code).toBe('BRANCH_POINT_OUT_OF_RANGE')
    expect(body.error.message).toContain('99')
  })

  it('fork 内部错误（DB 故障）→ 500 FORK_FAILED，不再折叠成 404 吞故障', async () => {
    const { app, ctx } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Original', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await ctx.db.db.insert(sessionEntries).values({
      sessionId: created.id,
      tag: 'message',
      role: 'user',
      content: [{ _tag: 'text', text: 'msg1' }],
    })
    // 模拟 forkSession 内部多表事务失败（DB 故障）：此前 catch 一律折叠 404
    // 'Session not found'，故障被吞且误导排查方向。
    const txSpy = vi.spyOn(ctx.db.db, 'transaction').mockRejectedValue(new Error('db is corrupt'))
    const res = await app.request(`/${created.id}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageIndex: 0 }),
    })
    txSpy.mockRestore()
    expect(res.status).toBe(500)
    const body = (await res.json()) as APIErrorBody
    expect(body.error.code).toBe('FORK_FAILED')
    expect(body.error.message).toContain('db is corrupt')
  })

  it('fork catch 仅「Session not found」形态映射 404 正典中文文案', async () => {
    const { app, ctx } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Original', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await ctx.db.db.insert(sessionEntries).values({
      sessionId: created.id,
      tag: 'message',
      role: 'user',
      content: [{ _tag: 'text', text: 'msg1' }],
    })
    // 模拟守卫通过后源会话消失的竞态（forkSession 抛 Session not found 形态）：
    // 该形态是客户端 404 语义，文案对齐 SESSION_NOT_FOUND_MESSAGE 正典口径。
    const txSpy = vi
      .spyOn(ctx.db.db, 'transaction')
      .mockRejectedValue(new Error(`Session not found: ${created.id}`))
    const res = await app.request(`/${created.id}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageIndex: 0 }),
    })
    txSpy.mockRestore()
    expect(res.status).toBe(404)
    const body = (await res.json()) as APIErrorBody
    expect(body.error.code).toBe('NOT_FOUND')
    expect(body.error.message).toBe('会话不存在或已删除')
  })

  it('rebind 目标会话不存在 → 404 正典文案（与 DELETE/GET 同一口径）', async () => {
    const { app } = await setup()
    const res = await app.request('/00000000-0000-0000-0000-000000000000/rebind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: TEST_PROJECT }),
    })
    expect(res.status).toBe(404)
    const body = (await res.json()) as APIErrorBody
    expect(body.error.code).toBe('NOT_FOUND')
    expect(body.error.message).toBe('会话不存在或已删除')
  })

  it('GET /tree returns session tree', async () => {
    const { app } = await setup()
    await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Root', projectId: TEST_PROJECT }),
    })
    const res = await app.request('/tree')
    expect(res.status).toBe(200)
    const tree = (await res.json()) as unknown[]
    expect(Array.isArray(tree)).toBe(true)
    expect(tree.length).toBeGreaterThan(0)
  })

  it('GET /:id/llm-details returns empty array for no active run', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Detail', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    const res = await app.request(`/${created.id}/llm-details`)
    expect(res.status).toBe(200)
    const details = (await res.json()) as unknown[]
    expect(Array.isArray(details)).toBe(true)
  })

  it('P3：回收站会话不可改名（与详情读取 404 口径一致）', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Rename Me', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await app.request(`/${created.id}`, { method: 'DELETE' })
    const res = await app.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Renamed' }),
    })
    expect(res.status).toBe(404)
  })

  it('P3：回收站会话的 llm-details 404（会话本身已不可达）', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Detail Trash', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    await app.request(`/${created.id}`, { method: 'DELETE' })
    const res = await app.request(`/${created.id}/llm-details`)
    expect(res.status).toBe(404)
  })

  it('GET /:id/status 无活跃 run 返回 idle', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Status', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    const res = await app.request(`/${created.id}/status`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { _tag: string }
    expect(body._tag).toBe('idle')
  })

  it('GET /:id/status lastRun=paused 且无活跃 run → interrupted（重启后 run 内存态已丢）', async () => {
    const { app, ctx } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Paused', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    // 直接写 DB：lastRun.status='paused'（模拟热更新前暂停、进程已退出的遗留状态）
    await updateSessionLastRun(ctx.db, created.id, {
      status: 'paused',
      provider: 'p',
      model: 'm',
      startedAt: Date.now(),
    })
    const res = await app.request(`/${created.id}/status`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { _tag: string }
    expect(body._tag).toBe('interrupted')
  })

  it('GET /:id/llm-details/:callId 子端点已移除（段内 call 由前端从段取）', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'LLMSegment', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    // /:callId 子端点已删除；/llm-details/nope 不匹配任何路由 → 404
    const res = await app.request(`/${created.id}/llm-details/nope`)
    expect(res.status).toBe(404)
  })

  it('POST /:id/compact 不存在的会话 → 404', async () => {
    const { app } = await setup()
    const res = await app.request('/nonexistent/compact', { method: 'POST' })
    expect(res.status).toBe(404)
  })

  it('POST /:id/compact 消息过少的会话 → 200 compacted:false（不调 LLM）', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Compact', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    const res = await app.request(`/${created.id}/compact`, { method: 'POST' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { compacted: boolean; reason?: string }
    expect(body.compacted).toBe(false)
  })

  it('GET /:id/branches returns branches', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Main', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session
    const res = await app.request(`/${created.id}/branches`)
    expect(res.status).toBe(200)
    const branches = (await res.json()) as unknown[]
    expect(Array.isArray(branches)).toBe(true)
  })

  it('POST / with directory associates project', async () => {
    const { app } = await setup()
    const dir = mkdtempSync(join(tmpdir(), 'route-'))
    try {
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'S', directory: dir }),
      })
      expect(res.status).toBe(201)
      const session = (await res.json()) as Session
      expect(session.projectId).toBeTruthy()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('POST /:id/shake/preview 返回可 shake 区域', async () => {
    const { app, db } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Shake', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session

    const { appendMessage } = await import('../../session/message.js')
    await appendMessage(db, created.id, {
      role: 'tool',
      content: [
        {
          _tag: 'tool_result',
          id: 'call-1',
          tool: 'bash',
          output: { _tag: 'success', output: 'x'.repeat(5000) },
        },
      ],
    })

    const res = await app.request(`/${created.id}/shake/preview`, { method: 'POST' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { regions: Array<{ kind: string; tokens: number }> }
    expect(body.regions.length).toBeGreaterThan(0)
    expect(body.regions.some((r) => r.kind === 'toolResult')).toBe(true)
  })

  it('POST /:id/shake/preview 不存在的会话 → 404', async () => {
    const { app } = await setup()
    const res = await app.request('/nonexistent/shake/preview', { method: 'POST' })
    expect(res.status).toBe(404)
  })

  it('POST /:id/shake/apply 归档并替换内容', async () => {
    const { app, db } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ShakeApply', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session

    const { appendMessage } = await import('../../session/message.js')
    await appendMessage(db, created.id, {
      role: 'tool',
      content: [
        {
          _tag: 'tool_result',
          id: 'call-1',
          tool: 'bash',
          output: { _tag: 'success', output: 'x'.repeat(5000) },
        },
      ],
    })

    // preview 拿 regionId
    const previewRes = await app.request(`/${created.id}/shake/preview`, { method: 'POST' })
    const previewBody = (await previewRes.json()) as { regions: Array<{ id: string }> }
    const firstRegion = previewBody.regions[0]
    if (!firstRegion) throw new Error('preview returned no regions')
    const regionId = firstRegion.id

    // apply
    const applyRes = await app.request(`/${created.id}/shake/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regionIds: [regionId] }),
    })
    expect(applyRes.status).toBe(200)
    const applyBody = (await applyRes.json()) as { shaken: number; archiveId: string }
    expect(applyBody.shaken).toBe(1)
    expect(applyBody.archiveId).toBeTruthy()

    // 再次 preview：已 shaken 的不出现
    const previewRes2 = await app.request(`/${created.id}/shake/preview`, { method: 'POST' })
    const previewBody2 = (await previewRes2.json()) as { regions: unknown[] }
    expect(previewBody2.regions).toHaveLength(0)
  })

  it('POST /:id/shake/apply keeps message order when timestamps tie', async () => {
    // 会话内时间戳并列（fork 复制、跨机导入的历史数据）时，apply 此前走
    // 「删除受影响条目 + 原时间戳重插」——重插的行落到物理末尾，被 shake 的
    // 早期消息跳到时间线最后（顺序错乱，LLM 上下文里回复排到问题之前）。
    const { app, db } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ShakeOrder', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session

    const { getMessages, insertEntry } = await import('../../session/message.js')
    const tied = new Date('2026-01-01T00:00:00.000Z')
    await insertEntry(db, {
      sessionId: created.id,
      tag: 'message',
      role: 'user',
      content: [{ _tag: 'text', text: 'first' }],
      tokenCount: 1,
      createdAt: tied,
    })
    await insertEntry(db, {
      sessionId: created.id,
      tag: 'message',
      role: 'tool',
      content: [
        {
          _tag: 'tool_result',
          id: 'call-1',
          tool: 'bash',
          output: { _tag: 'success', output: 'x'.repeat(5000) },
        },
      ],
      tokenCount: 1,
      createdAt: tied,
    })
    await insertEntry(db, {
      sessionId: created.id,
      tag: 'message',
      role: 'assistant',
      content: [{ _tag: 'text', text: 'last' }],
      tokenCount: 1,
      createdAt: tied,
    })
    const before = await getMessages(db, created.id)
    expect(before).toHaveLength(3)

    const previewRes = await app.request(`/${created.id}/shake/preview`, { method: 'POST' })
    const previewBody = (await previewRes.json()) as { regions: Array<{ id: string }> }
    const region = previewBody.regions[0]
    if (!region) throw new Error('preview returned no regions')
    const applyRes = await app.request(`/${created.id}/shake/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regionIds: [region.id] }),
    })
    expect(applyRes.status).toBe(200)

    const after = await getMessages(db, created.id)
    expect(after.map((m) => m.id)).toEqual(before.map((m) => m.id))
    // 内容确实被替换（命中第二条消息的 tool_result），不是空操作
    const shakenPart = after[1]?.content[0] as { output?: { output?: string } } | undefined
    expect(shakenPart?.output?.output?.length ?? 0).toBeLessThan(5000)
  })

  it('POST /:id/shake/apply regionIds 不匹配 → 400', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Shake400', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session

    const res = await app.request(`/${created.id}/shake/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regionIds: ['nonexistent-id'] }),
    })
    expect(res.status).toBe(400)
  })

  it('POST /:id/shake/apply regionIds 非数组 → 400（而非 .filter TypeError 500）', async () => {
    const { app } = await setup()
    const createRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ShakeStr', projectId: TEST_PROJECT }),
    })
    const created = (await createRes.json()) as Session

    const res = await app.request(`/${created.id}/shake/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regionIds: 'abc' }),
    })
    expect(res.status).toBe(400)
  })

  it('GET / filters by projectId', async () => {
    const { app, db } = await setup()
    const dir = mkdtempSync(join(tmpdir(), 'route2-'))
    try {
      await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'WithProject', directory: dir }),
      })
      // P2 修复：POST / 强制 projectId——不传时 400（此前可创建任何视图都不可见的孤儿会话）
      const noProject = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'NoProject' }),
      })
      expect(noProject.status).toBe(400)
      const errBody = (await noProject.json()) as { error?: { code?: string } }
      expect(errBody.error?.code).toBe('PROJECT_REQUIRED')
      const project = await fromDirectory(db, dir)
      const res = await app.request(`/?projectId=${project.id}`)
      const sessions = (await res.json()) as Session[]
      expect(sessions.every((s) => s.projectId === project.id)).toBe(true)
      expect(sessions.some((s) => s.title === 'WithProject')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('POST /:id/restore 会话项目已删除时按 worktreePath 重建归属', async () => {
    const { app, ctx } = await setup()
    const dir = mkdtempSync(join(tmpdir(), 'rebind-'))
    try {
      // 会话绑定项目 + 记录 worktreePath（模拟项目删除前的落盘）
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'R', directory: dir }),
      })
      const session = (await created.json()) as Session
      await ctx.db.db.update(sessions).set({ worktreePath: dir }).where(eq(sessions.id, session.id))
      // 模拟项目已删除：FK set null + 软删除会话
      const project = await fromDirectory(ctx.db, dir)
      await ctx.db.db.delete(projects).where(eq(projects.id, project.id))
      await ctx.db.db
        .update(sessions)
        .set({ deletedAt: new Date() })
        .where(eq(sessions.id, session.id))

      const res = await app.request(`/${session.id}/restore`, { method: 'POST' })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        ok: boolean
        rebound?: boolean
        orphaned?: boolean
        recreatedProject?: { id: string; name: string | null } | null
      }
      expect(body.ok).toBe(true)
      expect(body.rebound).toBe(true)
      // P1-3：重建项目明示在响应中（前端据此提示，不再静默复活）
      expect(body.recreatedProject?.id).toBeTruthy()
      // 归属重建：会话 projectId 不再为空
      const after = await app.request(`/${session.id}`)
      const restored = (await after.json()) as Session
      expect(restored.projectId).toBeTruthy()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('P1-3：restoreMode=current-project 跳过重建，直接归属到请求项目', async () => {
    const { app, ctx } = await setup()
    const dir = mkdtempSync(join(tmpdir(), 'orphan-mode-'))
    const targetDir = mkdtempSync(join(tmpdir(), 'orphan-target-'))
    try {
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'R', directory: dir }),
      })
      const session = (await created.json()) as Session
      await ctx.db.db.update(sessions).set({ worktreePath: dir }).where(eq(sessions.id, session.id))
      // 模拟项目已删除：FK set null + 软删除会话
      const project = await fromDirectory(ctx.db, dir)
      await ctx.db.db.delete(projects).where(eq(projects.id, project.id))
      await ctx.db.db
        .update(sessions)
        .set({ deletedAt: new Date() })
        .where(eq(sessions.id, session.id))
      const target = await fromDirectory(ctx.db, targetDir)

      const res = await app.request(`/${session.id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: target.id, restoreMode: 'current-project' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        ok: boolean
        rebound?: boolean
        recreatedProject?: { id: string } | null
      }
      expect(body.ok).toBe(true)
      expect(body.rebound).toBe(true)
      // 未重建原项目：原目录项目记录保持删除状态
      expect(body.recreatedProject).toBeNull()
      const restored = await getSession(ctx.db, session.id)
      expect(restored?.projectId).toBe(target.id)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(targetDir, { recursive: true, force: true })
    }
  })

  it('DELETE /:id/forever 彻底删除回收站会话（不可恢复）', async () => {
    const { app, db } = await setup()
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'HardDelete', projectId: TEST_PROJECT }),
    })
    const session = (await created.json()) as Session
    await app.request(`/${session.id}`, { method: 'DELETE' })
    const res = await app.request(`/${session.id}/forever`, { method: 'DELETE' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; deleted: number }
    expect(body.ok).toBe(true)
    expect(body.deleted).toBeGreaterThanOrEqual(1)
    // 物理删除：回收站也不再有
    const deleted = await app.request('/deleted')
    const list = (await deleted.json()) as Session[]
    expect(list.some((s) => s.id === session.id)).toBe(false)
    // 未删除会话不可彻底删除 → 404
    const created2 = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Alive', projectId: TEST_PROJECT }),
    })
    const alive = (await created2.json()) as Session
    const res2 = await app.request(`/${alive.id}/forever`, { method: 'DELETE' })
    expect(res2.status).toBe(404)
    void db
  })

  it('P3-9：DELETE /:id/empty 物理删除真空会话；非空会话 409（不绕过回收站语义）', async () => {
    const { app, db } = await setup()
    // 真空会话：创建后无任何消息
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'EmptyShell', projectId: TEST_PROJECT }),
    })
    const session = (await created.json()) as Session
    const res = await app.request(`/${session.id}/empty`, { method: 'DELETE' })
    expect(res.status).toBe(200)
    // 物理删除：行消失（getSession 返回 null），且不进回收站
    expect(await getSession(db, session.id)).toBeNull()
    const deleted = await app.request('/deleted')
    const list = (await deleted.json()) as Session[]
    expect(list.some((s) => s.id === session.id)).toBe(false)
    // 非空会话（有消息）→ 409，且行保留
    const created2 = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'HasMsg', projectId: TEST_PROJECT }),
    })
    const withMsg = (await created2.json()) as Session
    await db.db.insert(sessionEntries).values({
      id: 'b1e2d3c4-0000-4000-8000-000000000001',
      sessionId: withMsg.id,
      tag: 'message',
      role: 'user',
      content: { text: 'hi' },
      tokenCount: 0,
    })
    const res2 = await app.request(`/${withMsg.id}/empty`, { method: 'DELETE' })
    expect(res2.status).toBe(409)
    expect(await getSession(db, withMsg.id)).not.toBeNull()
  })

  it('DELETE /deleted 清空回收站', async () => {
    const { app } = await setup()
    for (const title of ['A', 'B']) {
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, projectId: TEST_PROJECT }),
      })
      const session = (await created.json()) as Session
      await app.request(`/${session.id}`, { method: 'DELETE' })
    }
    const res = await app.request('/deleted', { method: 'DELETE' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; deleted: number }
    expect(body.ok).toBe(true)
    expect(body.deleted).toBeGreaterThanOrEqual(2)
    const after = await app.request('/deleted')
    expect((await after.json()) as Session[]).toEqual([])
  })

  it('GET /:id/archives 列出归档（含 /clear 归档），?q= 搜索', async () => {
    const { app, db } = await setup()
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Archived', projectId: TEST_PROJECT }),
    })
    const session = (await created.json()) as Session
    await archiveOriginalEntries(
      db,
      session.id,
      [
        {
          id: '11111111-1111-4111-8111-111111111111',
          sessionId: session.id,
          role: 'user',
          content: [{ _tag: 'text', text: '机密内容 xyz' }],
          tokenCount: 1,
          createdAt: Date.now(),
        },
      ],
      'clear',
      'Cleared 1 entries',
      '22222222-2222-4222-8222-222222222222',
    )
    const res = await app.request(`/${session.id}/archives`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { archives: unknown[] }
    expect(body.archives).toHaveLength(1)
    // 搜索命中
    const hit = await app.request(`/${session.id}/archives?q=${encodeURIComponent('xyz')}`)
    expect(((await hit.json()) as { archives: unknown[] }).archives).toHaveLength(1)
    // 搜索未命中
    const miss = await app.request(`/${session.id}/archives?q=${encodeURIComponent('nope')}`)
    expect(((await miss.json()) as { archives: unknown[] }).archives).toHaveLength(0)
  })

  it('GET /:id/export 导出会话（元数据 + 消息 + 归档）', async () => {
    const { app } = await setup()
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ExportMe', projectId: TEST_PROJECT }),
    })
    const session = (await created.json()) as Session
    const res = await app.request(`/${session.id}/export`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      version: number
      session: Session
      messages: unknown[]
      archives: unknown[]
    }
    expect(body.version).toBe(1)
    expect(body.session.id).toBe(session.id)
    expect(Array.isArray(body.messages)).toBe(true)
    expect(Array.isArray(body.archives)).toBe(true)
  })

  it('P2-1：导出默认剥离权限态（permissionMode/alwaysAllow）', async () => {
    const { app, ctx } = await setup()
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ExportMe', projectId: TEST_PROJECT }),
    })
    const session = (await created.json()) as Session
    // 给会话挂上权限态（等价于用户在会话内切换 auto + 建立白名单）
    await ctx.db.db
      .update(sessions)
      .set({ metadata: { permissionMode: 'auto', alwaysAllow: ['bash'] } })
      .where(eq(sessions.id, session.id))
    const res = await app.request(`/${session.id}/export`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { session: Session }
    const meta = body.session.metadata as Record<string, unknown>
    expect(meta.permissionMode).toBeUndefined()
    expect(meta.alwaysAllow).toBeUndefined()
  })

  it('P2-1：?includePermissions=1 显式保留权限态（与 importPermissions 对称）', async () => {
    const { app, ctx } = await setup()
    const created = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ExportMe', projectId: TEST_PROJECT }),
    })
    const session = (await created.json()) as Session
    await ctx.db.db
      .update(sessions)
      .set({ metadata: { permissionMode: 'auto', alwaysAllow: ['bash'] } })
      .where(eq(sessions.id, session.id))
    const res = await app.request(`/${session.id}/export?includePermissions=1`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { session: Session }
    const meta = body.session.metadata as Record<string, unknown>
    expect(meta.permissionMode).toBe('auto')
    expect(meta.alwaysAllow).toEqual(['bash'])
  })

  describe('POST /import 会话导入', () => {
    it('导入导出 JSON：新会话含原消息（id/时间戳保留）', async () => {
      const { app, ctx } = await setup()
      // 构造可导入载荷：一个项目 + 一条导出会话
      const projectId = 'import-target-project'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-target' })
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Origin', projectId }),
      })
      const origin = (await created.json()) as Session
      await ctx.db.db.insert(sessionEntries).values({
        sessionId: origin.id,
        tag: 'message',
        role: 'user',
        content: [{ _tag: 'text', text: 'hello import' }],
      })
      const exportRes = await app.request(`/${origin.id}/export`)
      const exported = (await exportRes.json()) as Record<string, unknown>

      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...exported, projectId }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        ok: boolean
        sessionId: string
        messageCount: number
      }
      expect(body.ok).toBe(true)
      expect(body.messageCount).toBe(1)

      // 导入后新会话属于目标项目，消息可读
      const msgs = await app.request(`/${body.sessionId}/messages`)
      const msgList = (await msgs.json()) as Array<{ role: string }>
      expect(msgList).toHaveLength(1)
      expect(msgList[0]?.role).toBe('user')
      const imported = await getSession(ctx.db, body.sessionId)
      expect(imported?.projectId).toBe(projectId)
      expect(imported?.title).toBe('Origin')
    })

    it('导入无时间戳的载荷：消息时间戳严格递增（保持数组顺序）', async () => {
      // 载荷缺时间戳时 toDate 回退 now()：整批消息同毫秒 → 并列时间戳让会话内
      // 顺序退化为物理行序（任何删除+重插都会打乱消息顺序）。
      const { app, ctx } = await setup()
      const projectId = 'import-ts-project'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-ts' })
      const messages = ['m0', 'm1', 'm2', 'm3'].map((text) => ({
        role: 'user',
        content: [{ _tag: 'text', text }],
      }))

      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, session: { title: 'NoTs' }, messages, projectId }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { sessionId: string }

      const { getMessages } = await import('../../session/message.js')
      const imported = await getMessages(ctx.db, body.sessionId)
      const timestamps = imported.map((m) => m.createdAt)
      expect(timestamps).toHaveLength(4)
      expect(new Set(timestamps).size).toBe(timestamps.length)
      expect([...timestamps].sort((a, b) => a - b)).toEqual(timestamps)
    })

    it('无效载荷（缺 version/session/messages）→ 400', async () => {
      const { app } = await setup()
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ foo: 'bar' }),
      })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error?: { code?: string } }
      expect(body.error?.code).toBe('INVALID_EXPORT')
    })

    it('绑定不存在的项目 → 404', async () => {
      const { app } = await setup()
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: 1,
          session: { title: 'X' },
          messages: [],
          projectId: 'no-such-project',
        }),
      })
      expect(res.status).toBe(404)
    })

    it('同一导出重复导入 → 每次生成新会话（同库复制/恢复安全）', async () => {
      const { app, ctx } = await setup()
      const projectId = 'import-dup-project'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-dup' })
      const payload = {
        version: 1,
        session: { title: 'Dup' },
        projectId,
        messages: [
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            sessionId: 'ignored',
            role: 'user',
            content: [{ _tag: 'text', text: 'x' }],
            tokenCount: 1,
            createdAt: Date.now(),
          },
        ],
      }
      const first = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      expect(first.status).toBe(200)
      const firstBody = (await first.json()) as { sessionId: string }
      const second = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      expect(second.status).toBe(200)
      const secondBody = (await second.json()) as { sessionId: string }
      expect(secondBody.sessionId).not.toBe(firstBody.sessionId)
      // 两份均有完整消息
      const a = (await (await app.request(`/${firstBody.sessionId}/messages`)).json()) as unknown[]
      const b = (await (await app.request(`/${secondBody.sessionId}/messages`)).json()) as unknown[]
      expect(a).toHaveLength(1)
      expect(b).toHaveLength(1)
    })

    it('导入带 parentId 的导出 → flattened=true（分支树被扁平化）', async () => {
      const { app, ctx } = await setup()
      const projectId = 'import-flat-project'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-flat' })
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: 1,
          session: { title: 'Forked', parentId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
          messages: [],
          projectId,
        }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { flattened: boolean }
      expect(body.flattened).toBe(true)
    })

    it('未显式确认（importPermissions 缺省）→ 权限态剥离', async () => {
      const { app, ctx } = await setup()
      const projectId = 'import-meta-project'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-meta' })
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: 1,
          session: {
            title: 'Auto',
            metadata: { permissionMode: 'auto', alwaysAllow: ['bash', 42], junk: 'x' },
          },
          messages: [],
          projectId,
        }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        sessionId: string
        flattened: boolean
        permissionsMigrated: boolean
      }
      expect(body.flattened).toBe(false)
      expect(body.permissionsMigrated).toBe(false)
      const imported = await getSession(ctx.db, body.sessionId)
      // 默认剥离：导入会话不携带任何权限态（防跨机器静默继承 auto/alwaysAllow）。
      const importedMeta = imported?.metadata
      expect(importedMeta?.permissionMode).toBeUndefined()
      expect((importedMeta as Record<string, unknown> | undefined)?.alwaysAllow).toBeUndefined()
    })

    it('importPermissions=true → permissionMode/alwaysAllow 随迁（白名单仅保留字符串）', async () => {
      const { app, ctx } = await setup()
      const projectId = 'import-meta-project2'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-meta2' })
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: 1,
          session: {
            title: 'Auto',
            metadata: { permissionMode: 'auto', alwaysAllow: ['bash', 42], junk: 'x' },
          },
          messages: [],
          projectId,
          importPermissions: true,
        }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        sessionId: string
        permissionsMigrated: boolean
      }
      expect(body.permissionsMigrated).toBe(true)
      const imported = await getSession(ctx.db, body.sessionId)
      expect(imported?.metadata.permissionMode).toBe('auto')
      // 白名单仅保留字符串工具名
      const meta = imported?.metadata as Record<string, unknown>
      expect(meta.alwaysAllow).toEqual(['bash'])
    })

    it('P0-1/P2-7：导入 segments 剥离 call id 并按消息时间窗裁剪——不进入成本账本', async () => {
      const { app, ctx } = await setup()
      const projectId = 'import-ledger-project'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-ledger' })
      const now = Date.now()
      const oldCallId = crypto.randomUUID()
      const futureCallId = crypto.randomUUID()
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: 1,
          session: {
            title: 'LedgerSafe',
            metadata: {
              segments: [
                {
                  provider: 'p',
                  model: 'm',
                  calls: [
                    {
                      id: oldCallId,
                      timestamp: now - 1000,
                      usage: { input: 10, output: 0 },
                      cost: 0.5,
                    },
                    {
                      // 晚于最后一条导入消息的调用不属于本副本（P2-7 裁剪）
                      id: futureCallId,
                      timestamp: now + 60_000,
                      usage: { input: 999, output: 0 },
                      cost: 99,
                    },
                  ],
                },
              ],
            },
          },
          messages: [
            {
              id: crypto.randomUUID(),
              role: 'user',
              content: [{ _tag: 'text', text: 'hello' }],
              createdAt: now,
            },
          ],
          projectId,
        }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { sessionId: string }
      const imported = await getSession(ctx.db, body.sessionId)
      const segs = (imported?.metadata.segments ?? []) as Array<{
        calls: Array<Record<string, unknown>>
      }>
      expect(segs).toHaveLength(1)
      expect(segs[0]?.calls).toHaveLength(1)
      const kept = segs[0]?.calls[0] as Record<string, unknown>
      // P0-1：call id 被剥离 → backfill 跳过，账本保持本机真实消费
      expect(kept.id).toBeUndefined()
      // 展示统计保留（会话信息面板/徽标仍显示继承成本）
      expect(kept.cost).toBe(0.5)
      // 未来调用被裁剪
      const { backfillUsageEvents } = await import('../../session/usage.js')
      await expect(backfillUsageEvents(ctx.db)).resolves.toBe(0)
      const rows = await ctx.db.db.select().from(usageEvents)
      expect(rows).toHaveLength(0)
    })

    it('畸形 content 分片（text 非字符串/tool 字段类型违规）不毒化会话——导入后 token 估算不崩溃', async () => {
      const { app, ctx } = await setup()
      const projectId = 'import-poison-part'
      await ctx.db.db
        .insert(projects)
        .values({ id: projectId, worktree: '/tmp/import-poison-part' })
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: 1,
          session: { title: 'Poison' },
          messages: [
            {
              role: 'user',
              content: [
                { _tag: 'text', text: 123 },
                { _tag: 'text', text: 'ok' },
                { _tag: 'tool_call', id: 'c1', tool: 'read', input: 'oops' },
                { _tag: 'tool_result', id: 'c1', tool: 'read', output: 'oops' },
              ],
            },
          ],
          projectId,
        }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { sessionId: string }
      // 毒化分片此前原样入库：续聊时 createAgent → estimateBudget → estimateMessageTokens
      // 在 estimateTokens(123) 处 TypeError，导入的会话每次对话都 500。
      const { getMessages } = await import('../../session/message.js')
      const { estimateMessageTokens } = await import('../../session/token.js')
      const msgs = await getMessages(ctx.db, body.sessionId)
      expect(msgs).toHaveLength(1)
      expect(() => estimateMessageTokens(msgs[0]?.content ?? [])).not.toThrow()
      // 结构合法分片保留，非法分片丢弃（宁少勿坏）
      const texts = (msgs[0]?.content ?? [])
        .filter((p) => p._tag === 'text')
        .map((p) => (p._tag === 'text' ? p.text : ''))
      expect(texts).toEqual(['ok'])
    })

    it('tokenCount/createdAt 非有限数值（JSON 1e999）→ 收敛而非击穿 500', async () => {
      const { app, ctx } = await setup()
      const projectId = 'import-nonfinite'
      await ctx.db.db.insert(projects).values({ id: projectId, worktree: '/tmp/import-nonfinite' })
      // JSON.stringify 会把 JS 侧 Infinity 序列化成 null（攻击形状在测试构造处丢失）——
      // 手工拼装载荷原文，复现 JSON.parse('1e999') === Infinity 的真实输入。
      const raw = `{"version":1,"session":{"title":"NonFinite"},"projectId":"${projectId}","messages":[{"role":"user","content":[{"_tag":"text","text":"hi"}],"tokenCount":1e999,"createdAt":1e999}]}`
      const res = await app.request('/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { sessionId: string; messageCount: number }
      expect(body.messageCount).toBe(1)
      // tokenCount 收敛为 0（未知），createdAt 回退当前时间（非 Invalid Date）
      const { getMessages } = await import('../../session/message.js')
      const msgs = await getMessages(ctx.db, body.sessionId)
      expect(msgs[0]?.tokenCount).toBe(0)
      expect(Number.isFinite(msgs[0]?.createdAt)).toBe(true)
    })
  })

  describe('搜索回收站（P3）', () => {
    it('GET /search includeDeleted=1 命中回收站会话，默认搜索不含', async () => {
      const { app, ctx } = await setup()
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'trash-me', projectId: TEST_PROJECT }),
      })
      const session = (await created.json()) as Session
      await ctx.db.db.insert(sessionEntries).values({
        sessionId: session.id,
        tag: 'message',
        role: 'user',
        content: [{ _tag: 'text', text: 'needle-content' }],
      })
      await app.request(`/${session.id}`, { method: 'DELETE' })

      // 默认搜索不含回收站
      const normalRes = await app.request('/search?q=trash-me')
      expect(((await normalRes.json()) as { results: unknown[] }).results).toHaveLength(0)

      // includeDeleted=1：标题与内容均可命中
      const titleRes = await app.request('/search?q=trash-me&includeDeleted=1')
      const titleBody = (await titleRes.json()) as {
        results: Array<{ session: { id: string }; matchedBy: string }>
      }
      expect(titleBody.results).toHaveLength(1)
      expect(titleBody.results[0]?.session.id).toBe(session.id)

      const contentRes = await app.request('/search?q=needle-content&includeDeleted=1')
      const contentBody = (await contentRes.json()) as {
        results: Array<{ session: { id: string }; matchedBy: string }>
      }
      expect(contentBody.results).toHaveLength(1)
      expect(contentBody.results[0]?.matchedBy).toBe('content')
    })
  })

  describe('删除运行中会话（P2）', () => {
    it('DELETE /:id 先中止该会话的活跃 run 再软删除', async () => {
      const { app, ctx } = await setup()
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'running', projectId: TEST_PROJECT }),
      })
      const session = (await created.json()) as Session
      // 注册一个活跃 run（真实中止由 agentManager 内部处理，此处断言调用）。
      // 注意不能用 tryAcquire 占位模拟——占位期删除现返回 409（见下一用例）。
      ctx.agentManager.register({
        sessionId: session.id,
        state: {
          abortController: new AbortController(),
          status: { _tag: 'running', turnCount: 0, currentTool: undefined },
        } as never,
        deps: {} as never,
      })
      const abortSpy = vi.spyOn(ctx.agentManager, 'abort')

      const res = await app.request(`/${session.id}`, { method: 'DELETE' })
      expect(res.status).toBe(204)
      expect(abortSpy).toHaveBeenCalledWith(session.id)
    })

    it('DELETE /:id 占位期（starting）返回 409——占位无法中止，删除会让随后 register 的 run 写入已删除会话', async () => {
      const { app, ctx } = await setup()
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'starting', projectId: TEST_PROJECT }),
      })
      const session = (await created.json()) as Session
      ctx.agentManager.tryAcquire(session.id)

      const res = await app.request(`/${session.id}`, { method: 'DELETE' })
      expect(res.status).toBe(409)
      expect(((await res.json()) as { error?: { code?: string } }).error?.code).toBe('RUN_STARTING')
      // 会话未被删除：占位释放后仍可正常访问
      const getRes = await app.request(`/${session.id}`)
      expect(getRes.status).toBe(200)
    })

    it('P1：删除发起会话时一并中止其进行中的工作流 run（busy 映射路由）', async () => {
      const { app, ctx } = await setup()
      const created = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'workflow-initiator', projectId: TEST_PROJECT }),
      })
      const session = (await created.json()) as Session
      const wfSession = await createSession(
        ctx.db,
        'workflow: deploy 01-01 00:00',
        TEST_PROJECT,
        'workflow',
      )
      // 模拟 /workflow run：busy 映射 + 工作流会话活跃 run
      ctx.workflowBusyBySession.set(session.id, wfSession.id)
      ctx.agentManager.register({
        sessionId: wfSession.id,
        state: {
          abortController: new AbortController(),
          status: { _tag: 'running', turnCount: 0, currentTool: undefined },
        } as never,
        deps: {} as never,
      })
      const abortSpy = vi.spyOn(ctx.agentManager, 'abort')

      const res = await app.request(`/${session.id}`, { method: 'DELETE' })
      expect(res.status).toBe(204)
      expect(abortSpy).toHaveBeenCalledWith(wfSession.id)
    })
  })

  describe('子树恢复（P2）', () => {
    it('POST /:id/restore 连带还原派生会话（删除级联的对称）', async () => {
      const { app, ctx } = await setup()
      const parent = await createSession(ctx.db, 'root')
      const child = await createSession(
        ctx.db,
        'branch',
        undefined,
        undefined,
        undefined,
        parent.id,
      )
      await app.request(`/${parent.id}`, { method: 'DELETE' })
      // 级联入回收站
      const deletedBefore = await listDeletedSessions(ctx.db)
      expect(deletedBefore).toHaveLength(2)

      const res = await app.request(`/${parent.id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(200)
      // 父与分支一并还原
      expect(await listDeletedSessions(ctx.db)).toHaveLength(0)
      const restoredChild = await getSession(ctx.db, child.id)
      expect(restoredChild?.deletedAt).toBeNull()
    })

    it('POST /:id/restore 返回连带还原的祖先信息（供前端提示）', async () => {
      const { app, ctx } = await setup()
      const root = await createSession(ctx.db, 'root')
      const a = await createSession(ctx.db, 'a', undefined, undefined, undefined, root.id)
      const b = await createSession(ctx.db, 'b', undefined, undefined, undefined, root.id)
      // 先单独删除 a（批次1），再删除 root（批次2，级联 root+b）
      await app.request(`/${a.id}`, { method: 'DELETE' })
      await app.request(`/${root.id}`, { method: 'DELETE' })

      const res = await app.request(`/${a.id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        ok: boolean
        restoredAncestorCount: number
        crossedBatchAncestor: boolean
      }
      expect(body.ok).toBe(true)
      // 祖先 root 属于另一删除批次，被连带还原
      expect(body.restoredAncestorCount).toBe(1)
      expect(body.crossedBatchAncestor).toBe(true)
      // 兄弟 b 仍留回收站
      expect((await getSession(ctx.db, b.id))?.deletedAt).not.toBeNull()
    })

    // P2-2：删除项目会让该项目**整批**会话变成 projectId=null 的孤儿（FK set null）。
    // 在「未归属项目」分组里恢复其中一条子会话时，祖先链被连带还原，但此前只有
    // 目标会话拿到归属——侧栏按根会话 projectId 过滤整棵树，根仍无归属 ⇒ 恢复成功
    // 的会话在侧栏一条都不出现（提示却说「已恢复并归属到当前项目」），被连带还原的
    // 祖先也再无任何列表入口（回收站只列已删除会话）。
    it('孤儿会话恢复到当前项目时，连带还原的祖先一并归属（P2-2 可达性）', async () => {
      const { app, ctx } = await setup()
      const root = await createSession(ctx.db, 'orphan-root')
      const child = await createSession(
        ctx.db,
        'orphan-child',
        undefined,
        undefined,
        undefined,
        root.id,
      )
      // 整棵子树入回收站（与删除项目同形：无归属 + 已软删除）
      await app.request(`/${root.id}`, { method: 'DELETE' })
      expect(await listDeletedSessions(ctx.db)).toHaveLength(2)

      const res = await app.request(`/${child.id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: TEST_PROJECT, restoreMode: 'current-project' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        rebound: boolean
        orphaned: boolean
        adoptedCount: number
      }
      expect(body.rebound).toBe(true)
      expect(body.orphaned).toBe(false)
      // 连带还原的祖先也被归属 —— 少一个，整棵子树在侧栏就不可见
      expect(body.adoptedCount).toBe(1)
      const restoredChild = await getSession(ctx.db, child.id)
      const restoredRoot = await getSession(ctx.db, root.id)
      expect(restoredChild?.projectId).toBe(TEST_PROJECT)
      expect(restoredChild?.deletedAt).toBeNull()
      expect(restoredRoot?.projectId).toBe(TEST_PROJECT)
      expect(restoredRoot?.deletedAt).toBeNull()
    })

    // 回归（#5）：目标会话**已有归属**（恢复到 P2 的子会话）而连带还原的祖先仍无
    // 归属（属已删的 P1 或本来就是孤儿）时，此前 targetProject 只在「目标无归属」
    // 分支赋值、恒为 null，rebindUnboundSessions 整个被跳过——祖先保持
    // projectId=null，侧栏按根会话 projectId 过滤整棵树 ⇒ 恢复结果在目标所属项目
    // 里不可达，adoptedCount=0 也无任何提示。
    it('目标会话已有归属时，连带还原的无归属祖先也归属到目标项目', async () => {
      const { app, ctx } = await setup()
      // 祖先：无归属（与删除项目后的孤儿同形）
      const root = await createSession(ctx.db, 'orphan-root')
      // 目标：已有归属（TEST_PROJECT 充当 P2）
      const child = await createSession(
        ctx.db,
        'bound-child',
        TEST_PROJECT,
        undefined,
        undefined,
        root.id,
      )
      // 整棵子树入回收站（连带还原的前提：祖先也已软删除）
      await app.request(`/${root.id}`, { method: 'DELETE' })
      expect(await listDeletedSessions(ctx.db)).toHaveLength(2)

      // 目标已有归属：恢复不带 projectId，此前这条路径不触发连带归属
      const res = await app.request(`/${child.id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { rebound: boolean; adoptedCount: number }
      // 目标本就有归属，无需 rebind/recreatedProject
      expect(body.rebound).toBe(false)
      // 祖先被一并归属到目标所属项目 —— 根无归属则整棵子树在侧栏不可见
      expect(body.adoptedCount).toBe(1)
      const restoredRoot = await getSession(ctx.db, root.id)
      expect(restoredRoot?.projectId).toBe(TEST_PROJECT)
      expect(restoredRoot?.deletedAt).toBeNull()
      // 目标会话归属保持不变
      expect((await getSession(ctx.db, child.id))?.projectId).toBe(TEST_PROJECT)
    })

    it('连带还原的祖先已有归属时不被改写（跨项目祖先不计入 adoptedCount）', async () => {
      const { app, ctx } = await setup()
      const other = 'other-project'
      await ctx.db.db.insert(projects).values({ id: other, worktree: '/tmp/other-project' })
      const parent = await createSession(ctx.db, 'bound-parent', TEST_PROJECT)
      const child = await createSession(
        ctx.db,
        'orphan-child',
        undefined,
        undefined,
        undefined,
        parent.id,
      )
      await app.request(`/${child.id}`, { method: 'DELETE' })

      const res = await app.request(`/${child.id}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: other, restoreMode: 'current-project' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { adoptedCount: number }
      expect(body.adoptedCount).toBe(0)
      // 祖先属于别的项目：恢复后出现在它自己的项目视图里，归属保持不动
      expect((await getSession(ctx.db, parent.id))?.projectId).toBe(TEST_PROJECT)
      expect((await getSession(ctx.db, child.id))?.projectId).toBe(other)
    })

    it('GET /deleted 列表会标记首次看到时间（trashSeenAt）', async () => {
      const { app, ctx } = await setup()
      const s = await createSession(ctx.db, 'SeenSoon')
      await app.request(`/${s.id}`, { method: 'DELETE' })
      const before = await getSession(ctx.db, s.id)
      expect(before?.metadata.trashSeenAt).toBeUndefined()
      const res = await app.request('/deleted')
      expect(res.status).toBe(200)
      const after = await getSession(ctx.db, s.id)
      expect(after?.metadata.trashSeenAt).toBeDefined()
      expect(after?.metadata.trashSeenAt).toBeGreaterThan(after?.deletedAt ?? 0)
    })
  })
})

describe('session 写端点 body 形状校验', () => {
  /** 建一个会话，供 /:id 端点用例复用。 */
  async function withSession() {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: TEST_PROJECT }),
    })
    const session = (await res.json()) as Session
    return { app, sessionId: session.id }
  }

  it.each(['null', '[]', '"text"', '42', '{broken'])(
    'POST / body=%s → 400（此前 null body 在 body.title 处 500）',
    async (raw) => {
      const { app } = await setup()
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
      })
      expect(res.status).toBe(400)
    },
  )

  it('POST / 非字符串 title/directory → 按缺省处理而非 500', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: TEST_PROJECT, title: 42, directory: 7 }),
    })
    expect(res.status).toBe(201)
    const session = (await res.json()) as Session
    expect(session.title).toBe('New Session')
    expect(session.projectId).toBe(TEST_PROJECT)
  })

  it.each([
    ['patch', ''],
    ['post', '/fork'],
    ['post', '/restore'],
    ['post', '/rebind'],
    ['post', '/shake/apply'],
  ])('%s /:id%s null body → 400', async (method, suffix) => {
    const { app, sessionId } = await withSession()
    const res = await app.request(`/${sessionId}${suffix}`, {
      method: method.toUpperCase(),
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    })
    expect(res.status).toBe(400)
  })
})

describe('session 路径参数 id 格式校验', () => {
  const BAD_ID = 'not-a-uuid'

  it.each([
    ['get', '', ''],
    ['get', '/messages', ''],
    ['get', '/llm-details', ''],
    ['get', '/status', ''],
    ['get', '/branches', ''],
    ['post', '/open', '{}'],
    ['post', '/fork', '{}'],
    ['post', '/restore', '{}'],
    ['post', '/rebind', '{}'],
    ['post', '/shake/preview', '{}'],
    ['post', '/compact', '{}'],
    ['patch', '', '{}'],
    ['delete', '', ''],
    ['delete', '/empty', ''],
    ['delete', '/forever', ''],
  ])(
    '%s /:id%s 非 UUID → 404（此前 PG 22P02 击穿 500 并回显 SQL 错误）',
    async (method, suffix, rawBody) => {
      const { app } = await setup()
      const res = await app.request(`/${BAD_ID}${suffix}`, {
        method: method.toUpperCase(),
        headers: { 'Content-Type': 'application/json' },
        ...(rawBody ? { body: rawBody } : {}),
      })
      expect(res.status).toBe(404)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe('NOT_FOUND')
    },
  )

  it('合法 UUID 但不存在 → 404（守卫不改变既有语义）', async () => {
    const { app } = await setup()
    const res = await app.request('/00000000-0000-0000-0000-000000000000/messages')
    expect(res.status).toBe(404)
  })
})
