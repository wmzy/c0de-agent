import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { SSEStreamingApi } from 'hono/streaming'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../../core/config.js'
import type { WorkflowEntry } from '../../core/workflows/types.js'
import type { DB } from '../../db/client.js'
import { sessions } from '../../db/schema.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import { fromDirectory, trustProject } from '../../project/project.js'
import { appendMessage, getEntries, getMessages } from '../../session/message.js'
import { getLLMSegments } from '../../session/segments.js'
import {
  appendPendingSubagentNotice,
  createSession,
  getSession,
  listAllSessions,
  markBudgetPause,
  updateSessionLastRun,
} from '../../session/session.js'
import { getFileSnapshots } from '../../session/snapshot.js'
import type { ChatRequest, StreamChunk } from '../../shared/types/llm.js'
import { createServerContext } from '../context.js'
import { resolveAgentCwd } from '../runtime/session-guards.js'
import type { ServerContext } from '../types.js'
import { SSE_HEARTBEAT_INTERVAL_MS, startHeartbeat } from '../util/sse.js'
import { createChatRoute } from './chat.js'
import { createCommandsRoute } from './commands.js'
import { createSessionRoute } from './session.js'

const advisorMock = vi.hoisted(() => ({
  onNote: null as
    | null
    | ((note: { note: string; severity: 'nit' | 'concern' | 'blocker' }) => void),
}))

vi.mock('../../advisor/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../advisor/index.js')>()
  return {
    ...actual,
    createAdvisorRuntime: (
      config: Parameters<typeof actual.createAdvisorRuntime>[0],
      opts: Parameters<typeof actual.createAdvisorRuntime>[1],
    ) => {
      const real = actual.createAdvisorRuntime(config, opts)
      return {
        ...real,
        onTurnEnd: (input: { willContinue: boolean }) => {
          if (!input.willContinue) advisorMock.onNote = opts.onNote
        },
      }
    },
  }
})

function mockChatStream(): AsyncGenerator<StreamChunk> {
  return (async function* (): AsyncGenerator<StreamChunk> {
    yield { _tag: 'text', text: 'Hello' }
    yield { _tag: 'text', text: ' world' }
    yield { _tag: 'done' }
  })()
}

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

async function setup(
  opts: {
    cwd?: string
    chatStream?: ServerContext['chatStream']
    config?: ServerContext['config']
  } = {},
) {
  const db = dbHandle
  const session = await createSession(db, 'Test')
  const ctx = createServerContext({
    db,
    llmRegistry: createRegistry(),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.config ? { config: opts.config } : {}),
    chatStream: opts.chatStream ?? mockChatStream,
  })
  const app = createChatRoute(ctx)
  return { app, ctx, sessionId: session.id }
}

function parseSSEEvents(text: string): { event: string; data: string }[] {
  const events: { event: string; data: string }[] = []
  const blocks = text.split('\n\n')
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim())
    if (lines.length === 0) continue
    const eventLine = lines.find((l) => l.startsWith('event:'))
    const dataLine = lines.find((l) => l.startsWith('data:'))
    if (eventLine && dataLine) {
      events.push({
        event: eventLine.slice(6).trim(),
        data: dataLine.slice(5).trim(),
      })
    }
  }
  return events
}

describe('chat route (SSE)', () => {
  it('POST / without sessionId returns 400', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hi' }),
    })
    expect(res.status).toBe(400)
  })

  it('POST / without message returns 400', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    expect(res.status).toBe(400)
  })

  it('message 非字符串 → 400（而非 .trim TypeError 500）', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 42 }),
    })
    expect(res.status).toBe(400)
  })

  it('images 非数组 → 400（而非 for-of 非迭代 TypeError 500）', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi', images: {} }),
    })
    expect(res.status).toBe(400)
  })

  it('images 数组含 null 条目 → 400（而非读 null.data TypeError 500）', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi', images: [null] }),
    })
    expect(res.status).toBe(400)
  })

  it('images 条目缺 mediaType/data → 400 且不持久化毒化图片消息', async () => {
    const { app, ctx, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi', images: [{}] }),
    })
    expect(res.status).toBe(400)
    const entries = await getEntries(ctx.db, sessionId)
    const imageParts = entries.flatMap((e) =>
      'content' in e && Array.isArray(e.content)
        ? e.content.filter((p) => p && typeof p === 'object' && p._tag === 'image')
        : [],
    )
    expect(imageParts).toHaveLength(0)
  })

  it('images 条目 mediaType 非 image/ 前缀 → 400', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        message: 'hi',
        images: [{ mediaType: 'text/html', data: 'aGVsbG8=' }],
      }),
    })
    expect(res.status).toBe(400)
  })

  it('files 数组含非字符串条目 → 静默跳过（而非 path.resolve TypeError 500）', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi', files: [42] }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(parseSSEEvents(text).some((e) => e.event === 'done')).toBe(true)
  })

  it('POST / nonexistent session returns 404', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'nonexistent', message: 'hi' }),
    })
    expect(res.status).toBe(404)
  })

  it('P2：POST / 拒绝回收站会话（与删除心智模型对齐，不再向软删除会话写消息）', async () => {
    const { app, ctx, sessionId } = await setup()
    const session = await getSession(ctx.db, sessionId)
    if (!session) throw new Error('session missing')
    await ctx.db.db
      .update(sessions)
      .set({ deletedAt: new Date() })
      .where(eq(sessions.id, sessionId))
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(res.status).toBe(404)
    const body = (await res.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('NOT_FOUND')
  })

  it('POST / streams agent events', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'Hello' }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')

    const text = await res.text()
    const events = parseSSEEvents(text)

    const types = events.map((e) => e.event)
    expect(types).toContain('text_delta')
    expect(types).toContain('done')
  })

  it('POST / 带 body.agent=plan 使用只读工具集', async () => {
    const { app, ctx, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'test', agent: 'plan' }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    const events = parseSSEEvents(text)
    expect(events.some((e) => e.event === 'done')).toBe(true)
    const segs = await getLLMSegments(ctx.db, sessionId)
    const toolNames = new Set((segs[0]?.tools ?? []).map((t) => t.name))
    expect(toolNames.has('read')).toBe(true)
    expect(toolNames.has('bash')).toBe(false)
    expect(toolNames.has('write')).toBe(false)
    expect(toolNames.has('edit')).toBe(false)
  })

  it('POST / 带 body.agent=unknown 返回 400', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'test', agent: 'nonexistent' }),
    })
    expect(res.status).toBe(400)
  })

  it('POST / 带 body.agent=general（subagent）返回 400', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'test', agent: 'general' }),
    })
    expect(res.status).toBe(400)
  })

  it('POST / 带 body.agents 注入 subagent 指令前缀', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        message: '帮我实现 X',
        agents: ['coder'],
      }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    const events = parseSSEEvents(text)
    expect(events.some((e) => e.event === 'done')).toBe(true)
  })

  it('POST / 带 body.agents 全部无效 → 400（此前静默忽略）', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi', agents: ['nope', 'default'] }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('INVALID_AGENT_MENTION')
  })

  it('P3-10：body.agents 部分无效 → 400 并列出无效名（此前静默丢弃、用户以为已派发）', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi', agents: ['coder', 'typo-agent'] }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: { code: string; message?: string } }
    expect(body.error.code).toBe('INVALID_AGENT_MENTION')
    expect(body.error.message).toContain('typo-agent')
  })

  it('POST / text_delta events contain text content', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'Hi' }),
    })
    const text = await res.text()
    const events = parseSSEEvents(text)
    const textDeltas = events.filter((e) => e.event === 'text_delta')
    const combinedText = textDeltas.map((e) => JSON.parse(e.data).text as string).join('')
    expect(combinedText).toContain('Hello')
  })

  it('POST / unregisters from agentManager after completion', async () => {
    const { app, ctx, sessionId } = await setup()
    await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'Hi' }),
    })
    expect(ctx.agentManager.get(sessionId)).toBeUndefined()
  })

  it('POST / 模型变更且未确认 → 409 SEGMENT_BREAK_REQUIRED（含 activeSegment）', async () => {
    const { app, sessionId } = await setup()
    const first = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(first.status).toBe(200)
    await first.text()

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'more', model: 'other-model' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as {
      error: { code: string; details?: { activeSegment?: { model?: string } } }
    }
    expect(body.error.code).toBe('SEGMENT_BREAK_REQUIRED')
    expect(body.error.details?.activeSegment?.model).toBeTruthy()
  })

  it('POST / 会话已有活跃 run → 409 RUN_ACTIVE', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.agentManager.register({
      sessionId,
      state: {} as never,
      deps: {} as never,
    })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'second concurrent' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_ACTIVE')
  })

  it('POST / 活跃 run 期间变更型斜杠命令（/clear）→ 409 RUN_ACTIVE（P3 竞态守卫）', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.agentManager.register({ sessionId, state: {} as never, deps: {} as never })
    for (const cmd of ['/clear --yes', '/fork']) {
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, message: cmd }),
      })
      expect(res.status).toBe(409)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe('RUN_ACTIVE')
    }
    const compactRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/compact' }),
    })
    expect(compactRes.status).toBe(200)
    expect(await compactRes.text()).toContain('已排队')
    expect(ctx.agentManager.followUpCount(sessionId)).toBe(1)
  })

  it('POST / 同 sessionId 连发两次：第一个占住后第二个必 409 RUN_ACTIVE', async () => {
    const { app, ctx, sessionId } = await setup()
    const first = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'first' }),
    })
    expect(first.status).toBe(200)

    const second = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'second' }),
    })
    expect(second.status).toBe(409)
    const body = (await second.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_ACTIVE')

    await first.text()
    expect(ctx.agentManager.get(sessionId)).toBeUndefined()
    const third = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'third' }),
    })
    expect(third.status).toBe(200)
    await third.text()
  })

  it('POST / 守卫后提前返回（INVALID_AGENT）时释放占位，会话不被锁死', async () => {
    const { app, ctx, sessionId } = await setup()
    const bad = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'x', agent: 'nonexistent' }),
    })
    expect(bad.status).toBe(400)
    expect(ctx.agentManager.isStarting(sessionId)).toBe(false)
    expect(ctx.agentManager.get(sessionId)).toBeUndefined()

    const ok = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(ok.status).toBe(200)
    await ok.text()
  })

  it('POST / SEGMENT_BREAK_REQUIRED 409 时同样释放占位', async () => {
    const { app, ctx, sessionId } = await setup()
    const first = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    await first.text()

    const brk = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'more', model: 'other-model' }),
    })
    expect(brk.status).toBe(409)
    expect(ctx.agentManager.isStarting(sessionId)).toBe(false)

    const again = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'again' }),
    })
    expect(again.status).toBe(200)
    await again.text()
  })

  it('POST / 模型变更且带 confirmSegmentBreak → 200 开新段', async () => {
    const { app, ctx, sessionId } = await setup()
    const first = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    await first.text()

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        message: 'more',
        model: 'other-model',
        confirmSegmentBreak: true,
      }),
    })
    expect(res.status).toBe(200)
    await res.text()
    const segs = await getLLMSegments(ctx.db, sessionId)
    expect(segs).toHaveLength(2)
    expect(segs[1]?.model).toBe('other-model')
    expect(segs[1]?.trigger).toBe('model_change')
  })

  it('POST / 不带 tools 时启用全部注册工具（默认 enabled:["*"]）', async () => {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      config: { ...DEFAULT_CONFIG, tools: { enabled: ['*'], disabled: [] } },
      chatStream: mockChatStream,
    })
    const app = createChatRoute(ctx)

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'hi' }),
    })
    expect(res.status).toBe(200)
    await res.text()

    const segments = await getLLMSegments(db, session.id)
    expect(segments).toHaveLength(1)
    const toolNames = segments[0]?.tools.map((t) => t.name).sort()
    expect(toolNames).toEqual([
      'ask',
      'bash',
      'bash_job',
      'edit',
      'glob',
      'grep',
      'load_tools',
      'lsp',
      'propose_plan',
      'read',
      'recall',
      'send',
      'task',
      'write',
      'yield',
    ])
  })

  it('POST / 绑定项目的会话保留项目绑定工具（kanban），与未绑定会话剔除对称', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-kanban-tool-'))
    const db = dbHandle
    const project = await fromDirectory(db, dir)
    await trustProject(db, project.id)
    const session = await createSession(db, 'WithProject', project.id)
    let capturedSystem = ''
    const streamFn = (_c: unknown, request: ChatRequest) => {
      capturedSystem = request.system ?? ''
      return mockChatStream()
    }
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      config: { ...DEFAULT_CONFIG, tools: { enabled: ['*'], disabled: [] } },
      cwd: dir,
      chatStream: streamFn as unknown as ServerContext['chatStream'],
    })
    const app = createChatRoute(ctx)

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'hi' }),
    })
    expect(res.status).toBe(200)
    await res.text()

    const segments = await getLLMSegments(db, session.id)
    expect(segments).toHaveLength(1)
    const toolNames = segments[0]?.tools.map((t) => t.name).sort()
    expect(toolNames).not.toContain('kanban')
    expect(capturedSystem).toContain('## Discoverable Tools')
    expect(capturedSystem).toContain('**kanban**')
  })

  it('POST / config.tools.disabled 工具不进入 LLM 工具集', async () => {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      config: { ...DEFAULT_CONFIG, tools: { enabled: ['*'], disabled: ['bash', 'grep'] } },
      chatStream: mockChatStream,
    })
    const app = createChatRoute(ctx)

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'hi' }),
    })
    expect(res.status).toBe(200)
    await res.text()

    const segments = await getLLMSegments(db, session.id)
    const toolNames = segments[0]?.tools.map((t) => t.name).sort()
    expect(toolNames).not.toContain('bash')
    expect(toolNames).not.toContain('grep')
    expect(toolNames).toContain('read')
  })

  it('POST / chatStream 抛错时 SSE 流仍以 done 结束', async () => {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const throwingStream = (): AsyncGenerator<StreamChunk> =>
      (async function* (): AsyncGenerator<StreamChunk> {
        yield { _tag: 'text', text: 'partial' }
        throw new Error('stream blew up')
      })()
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: throwingStream,
    })
    const app = createChatRoute(ctx)

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'hi' }),
    })
    expect(res.status).toBe(200)
    const events = parseSSEEvents(await res.text())
    const types = events.map((e) => e.event)
    expect(types).toContain('error')
    expect(types).toContain('done')
    const errorIdx = types.indexOf('error')
    const doneIdx = types.indexOf('done')
    expect(doneIdx).toBeGreaterThan(errorIdx)
  })

  it('resolveAgentCwd: returns worktree when session has project', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cwd-'))
    try {
      const db = dbHandle
      const project = await fromDirectory(db, dir)
      const ctx = createServerContext({
        db,
        llmRegistry: createRegistry(),
        chatStream: mockChatStream,
      })
      const cwd = await resolveAgentCwd(ctx, { projectId: project.id })
      expect(cwd).toBe(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolveAgentCwd: 会话落盘了 worktreePath → 优先于项目 worktree（CLI 子目录会话绑定根项目，工具在原目录执行）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cwd-'))
    try {
      const sub = join(dir, 'packages', 'app')
      await mkdir(sub, { recursive: true })
      const db = dbHandle
      const project = await fromDirectory(db, dir)
      const ctx = createServerContext({
        db,
        llmRegistry: createRegistry(),
        chatStream: mockChatStream,
      })
      const cwd = await resolveAgentCwd(ctx, { projectId: project.id, worktreePath: sub })
      expect(cwd).toBe(sub)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolveAgentCwd: falls back to ctx.cwd when no project', async () => {
    const db = dbHandle
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: mockChatStream,
      cwd: '/some/base',
    })
    const cwd = await resolveAgentCwd(ctx, { projectId: null })
    expect(cwd).toBe('/some/base')
  })

  it('resolveAgentCwd: 无项目但有 worktreePath → 用 worktreePath（项目删除后恢复的会话）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cwd-wt-'))
    try {
      const db = dbHandle
      const ctx = createServerContext({
        db,
        llmRegistry: createRegistry(),
        chatStream: mockChatStream,
        cwd: '/some/base',
      })
      const cwd = await resolveAgentCwd(ctx, { projectId: null, worktreePath: dir })
      expect(cwd).toBe(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolveAgentCwd: worktreePath 失效 → 抛 WORKTREE_MISSING 而非静默回退 serve cwd', async () => {
    const db = dbHandle
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: mockChatStream,
      cwd: '/some/base',
    })
    await expect(
      resolveAgentCwd(ctx, { projectId: null, worktreePath: '/nonexistent/deleted-dir' }),
    ).rejects.toThrow(/WORKTREE_MISSING/)
  })

  it('/help 命令返回命令列表文本，不启动 agent', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/help' }),
    })
    expect(res.status).toBe(200)
    const events = parseSSEEvents(await res.text())
    const types = events.map((e) => e.event)
    expect(types).toContain('text_delta')
    expect(types).toContain('done')
    const text = events
      .filter((e) => e.event === 'text_delta')
      .map((e) => JSON.parse(e.data).text as string)
      .join('')
    expect(text).toContain('/compact')
  })

  it('/clear --yes 清空当前会话消息后返回成功', async () => {
    const { app, ctx, sessionId } = await setup()
    await appendMessage(ctx.db, sessionId, {
      role: 'user',
      content: [{ _tag: 'text', text: 'hello' }],
    })
    expect(await getEntries(ctx.db, sessionId)).toHaveLength(1)

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/clear --yes' }),
    })
    expect(res.status).toBe(200)
    const events = parseSSEEvents(await res.text())
    const text = events
      .filter((e) => e.event === 'text_delta')
      .map((e) => JSON.parse(e.data).text as string)
      .join('')
    expect(text).toContain('已清空')
    expect(await getEntries(ctx.db, sessionId)).toHaveLength(0)
  })

  it('/clear 缺 --yes 拒绝且消息保留', async () => {
    const { app, ctx, sessionId } = await setup()
    await appendMessage(ctx.db, sessionId, {
      role: 'user',
      content: [{ _tag: 'text', text: 'keep' }],
    })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/clear' }),
    })
    expect(res.status).toBe(200)
    expect(await getEntries(ctx.db, sessionId)).toHaveLength(1)
  })

  it('config.slashCommands.enabled 过滤：未启用命令返回提示而非执行', async () => {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      config: { ...DEFAULT_CONFIG, slashCommands: { enabled: ['/help'] } },
      chatStream: mockChatStream,
    })
    const app = createChatRoute(ctx)
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: '/compact' }),
    })
    expect(res.status).toBe(200)
    const events = parseSSEEvents(await res.text())
    const text = events
      .filter((e) => e.event === 'text_delta')
      .map((e) => JSON.parse(e.data).text as string)
      .join('')
    expect(text).toContain('未启用')
  })

  it('POST / 插件注册的斜杠命令通过共享 registry 执行', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.pluginRegistry.slashRegistry.register({
      name: 'mycommand',
      description: 'plugin command',
      plugin: true,
      execute: async (args) => ({ _tag: 'text', text: `plugin:${args}` }),
    })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/mycommand hello' }),
    })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('plugin:hello')
  })

  it('未知斜杠命令回退为正常消息发给 agent', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/foobarbaz' }),
    })
    expect(res.status).toBe(200)
    const events = parseSSEEvents(await res.text())
    const types = events.map((e) => e.event)
    expect(types).toContain('text_delta')
    expect(types).toContain('done')
    const text = events
      .filter((e) => e.event === 'text_delta')
      .map((e) => JSON.parse(e.data).text as string)
      .join('')
    expect(text).toContain('Hello')
  })
})

describe('chat route (control endpoints)', () => {
  it('POST /abort without active run returns aborted: false', async () => {
    const { app } = await setup()
    const res = await app.request('/abort', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'nope' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { aborted: boolean }
    expect(body.aborted).toBe(false)
  })

  it('POST /abort 中止暂停中的 run → 清掉 budgetPauseReason（中止不是「已确认继续」，下一个 run 仍受预算护栏）', async () => {
    const { app, ctx, sessionId } = await setup()
    await markBudgetPause(dbHandle as DB, sessionId, 'monthly budget exceeded')
    const abortOf = () =>
      app.request('/abort', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      })
    expect(((await (await abortOf()).json()) as { aborted: boolean }).aborted).toBe(false)
    expect((await getSession(dbHandle as DB, sessionId))?.metadata.budgetPauseReason).toBe(
      'monthly budget exceeded',
    )
    vi.spyOn(ctx.agentManager, 'abort').mockReturnValue(true)
    expect(((await (await abortOf()).json()) as { aborted: boolean }).aborted).toBe(true)
    expect(
      (await getSession(dbHandle as DB, sessionId))?.metadata.budgetPauseReason,
    ).toBeUndefined()
  })

  it('占位期间 abort/pause/resume/steer 返回 409 RUN_STARTING', async () => {
    const { app, ctx, sessionId } = await setup()
    expect(ctx.agentManager.tryAcquire(sessionId)).toBe(true)

    const cases: Array<[string, Record<string, string>]> = [
      ['/abort', { sessionId }],
      ['/pause', { sessionId }],
      ['/resume', { sessionId }],
      ['/steer', { sessionId, message: 'm' }],
    ]
    for (const [path, body] of cases) {
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(res.status).toBe(409)
      const json = (await res.json()) as { error: { code: string } }
      expect(json.error.code).toBe('RUN_STARTING')
    }

    ctx.agentManager.unregister(sessionId)
    const res = await app.request('/abort', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { aborted: boolean }).aborted).toBe(false)
  })

  it('POST /pause without active run returns paused: false', async () => {
    const { app } = await setup()
    const res = await app.request('/pause', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'nope' }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { paused: boolean }).paused).toBe(false)
  })

  it('P1：pause/resume 级联子 agent run（后台任务随主 run 暂停/恢复）', async () => {
    const { app, ctx, sessionId } = await setup()
    const parentState = { status: { _tag: 'running' } } as never
    const childState = { status: { _tag: 'running' } } as never
    ctx.agentManager.register({ sessionId, state: parentState, deps: {} as never })
    const childId = 'child-session-1'
    ctx.agentManager.register({
      sessionId: childId,
      parentSessionId: sessionId,
      state: childState,
      deps: {} as never,
    })

    const pauseRes = await app.request('/pause', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    expect(pauseRes.status).toBe(200)
    expect(((await pauseRes.json()) as { paused: boolean }).paused).toBe(true)
    expect(ctx.agentManager.get(sessionId)?.state.status._tag).toBe('paused')
    expect(ctx.agentManager.get(childId)?.state.status._tag).toBe('paused')

    const resumeRes = await app.request('/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    expect(resumeRes.status).toBe(200)
    expect(((await resumeRes.json()) as { resumed: boolean }).resumed).toBe(true)
    expect(ctx.agentManager.get(sessionId)?.state.status._tag).toBe('running')
    expect(ctx.agentManager.get(childId)?.state.status._tag).toBe('running')
  })

  it('POST /resume without active run returns resumed: false', async () => {
    const { app } = await setup()
    const res = await app.request('/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'nope' }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { resumed: boolean }).resumed).toBe(false)
  })

  it('POST /steer without active run returns steered: false', async () => {
    const { app } = await setup()
    const res = await app.request('/steer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'nope', message: 'msg' }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { steered: boolean }).steered).toBe(false)
  })

  it('P1：工作流运行期间 steer 路由到实际 workflow run（此前恒 false 静默丢失）', async () => {
    const { app, ctx, sessionId } = await setup()
    const wfSession = await createSession(
      ctx.db,
      'workflow: deploy 01-01 00:00',
      undefined,
      'workflow',
    )
    ctx.workflowBusyBySession.set(sessionId, wfSession.id)
    ctx.agentManager.register({
      sessionId: wfSession.id,
      state: { steeringQueue: [] } as never,
      deps: {} as never,
    })

    const res = await app.request('/steer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '改用 pnpm 安装' }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { steered: boolean }).steered).toBe(true)
    const wfRun = ctx.agentManager.get(wfSession.id)
    expect(wfRun).toBeDefined()
    const steeringQueue = (wfRun?.state as { steeringQueue: string[] } | undefined)?.steeringQueue
    expect(steeringQueue).toContain('改用 pnpm 安装')
  })

  it.each(['/abort', '/pause', '/resume', '/steer'])(
    'POST %s 畸形 JSON body → 400 而非 500',
    async (path) => {
      const { app } = await setup()
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{broken-json',
      })
      expect(res.status).toBe(400)
    },
  )

  it.each(['/abort', '/pause', '/resume', '/steer'])(
    'POST %s null body → 400 而非 500',
    async (path) => {
      const { app } = await setup()
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'null',
      })
      expect(res.status).toBe(400)
    },
  )

  it.each(['/abort', '/pause', '/resume', '/steer'])(
    'POST %s 缺 sessionId → 400 而非静默 false',
    async (path) => {
      const { app } = await setup()
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(path === '/steer' ? { message: 'm' } : {}),
      })
      expect(res.status).toBe(400)
    },
  )
})

describe('POST / 多模态与文件上下文', () => {
  let tmpCwd: string | undefined
  afterEach(() => {
    if (tmpCwd) {
      rmSync(tmpCwd, { recursive: true, force: true })
      tmpCwd = undefined
    }
  })

  it('images 字段随消息持久化为 image part', async () => {
    const { app, sessionId, ctx } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        message: '看图',
        images: [{ mediaType: 'image/png', data: 'BASE64DATA' }],
      }),
    })
    expect(res.status).toBe(200)
    await res.text()
    const entries = await getEntries(ctx.db, sessionId)
    const userMsg = entries.find((e) => !('_tag' in e) && e.role === 'user')
    expect(userMsg).toBeTruthy()
    const imagePart = (userMsg as { content: Array<{ _tag: string }> }).content.find(
      (p) => p._tag === 'image',
    )
    expect(imagePart).toBeTruthy()
  })

  it('纯图片消息（无文本）被放行并持久化为 image part', async () => {
    const { app, sessionId, ctx } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        images: [{ mediaType: 'image/png', data: 'BASE64DATA' }],
      }),
    })
    expect(res.status).toBe(200)
    await res.text()
    const entries = await getEntries(ctx.db, sessionId)
    const userMsg = entries.find((e) => !('_tag' in e) && e.role === 'user')
    expect(userMsg).toBeTruthy()
    const content = (userMsg as { content: Array<{ _tag: string }> }).content
    expect(content.some((p) => p._tag === 'image')).toBe(true)
    expect(content.some((p) => p._tag === 'text')).toBe(false)
  })

  it('无文本无图片时返回可操作的 400', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, images: [] }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error?: { message?: string } }
    expect(body.error?.message).toContain('消息内容不能为空')
  })

  it('files 字段写入文件快照', async () => {
    tmpCwd = mkdtempSync(join(tmpdir(), 'c0de-files-'))
    await writeFile(join(tmpCwd, 'tmp.txt'), 'hello file context')
    const { app, sessionId, ctx } = await setup({ cwd: tmpCwd })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'q', files: ['tmp.txt'] }),
    })
    expect(res.status).toBe(200)
    await res.text()
    const snapshots = await getFileSnapshots(ctx.db, sessionId)
    expect(
      snapshots.some((s) => s.filePath === 'tmp.txt' && s.content === 'hello file context'),
    ).toBe(true)
  })

  it('无 images/files 时行为不变（向后兼容）', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'plain text' }),
    })
    expect(res.status).toBe(200)
  })
})

describe('commands route', () => {
  it('GET / 返回内置斜杠命令', async () => {
    const { ctx } = await setup()
    const app = createCommandsRoute(ctx)
    const res = await app.request('/', { method: 'GET' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { commands: Array<{ name: string }> }
    const names = body.commands.map((c) => c.name)
    expect(names).toContain('help')
    expect(names).toContain('clear')
    expect(names).toContain('model')
  })
})

describe('pendingSubagentNotices 注入', () => {
  it('下一次聊天开始把排队的后台子 agent 通知作为 steering 注入并清空 metadata', async () => {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const captured: Array<{ role: string; content: unknown }> = []
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: (
        _ctx: unknown,
        request: { messages: Array<{ role: string; content: unknown }> },
      ): AsyncGenerator<StreamChunk> => {
        for (const m of request.messages) captured.push(m)
        return mockChatStream()
      },
    })
    const app = createChatRoute(ctx)
    await appendPendingSubagentNotice(
      db,
      session.id,
      '<task id="c1" state="completed">\n<task_result>\nbg done\n</task_result>\n</task>',
    )
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'next message' }),
    })
    expect(res.status).toBe(200)
    await res.text()
    expect(
      captured.some(
        (m) =>
          m.role === 'system' &&
          typeof m.content === 'string' &&
          m.content.includes('<task id="c1"') &&
          m.content.includes('bg done'),
      ),
    ).toBe(true)
    const row = await getSession(db, session.id)
    expect(row?.metadata.pendingSubagentNotices).toBeUndefined()
  })
})

describe('workflowz 关键词 steering 注入', () => {
  function makeCapturingStream(captured: Array<{ role: string; content: unknown }>) {
    return (
      _ctx: unknown,
      request: { messages: Array<{ role: string; content: unknown }> },
    ): AsyncGenerator<StreamChunk> => {
      for (const m of request.messages) captured.push(m)
      return mockChatStream()
    }
  }

  async function setupWithCapture() {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const captured: Array<{ role: string; content: unknown }> = []
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: makeCapturingStream(captured),
    })
    const app = createChatRoute(ctx)
    return { app, ctx, sessionId: session.id, captured }
  }

  it('workflowz 消息注入含已注册工作流名的 steering system 消息', async () => {
    const { app, ctx, sessionId, captured } = await setupWithCapture()

    const customWf: WorkflowEntry = {
      meta: {
        name: 'test-steering-wf',
        description: 'A custom workflow for steering injection test',
      },
      source: 'user',
      execute: async () => ({ output: 'done' }),
    }
    ctx.workflowRegistry?.register(customWf)

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '请 workflowz 帮我分析这段代码' }),
    })
    expect(res.status).toBe(200)
    await res.text()

    const steeringMsgs = captured.filter(
      (m) =>
        m.role === 'system' &&
        typeof m.content === 'string' &&
        m.content.includes('workflow-notice'),
    )
    expect(steeringMsgs.length).toBeGreaterThan(0)
    const notice = String(steeringMsgs[0]?.content)
    expect(notice).toContain('test-steering-wf')
    expect(notice).toContain('A custom workflow for steering injection test')
    expect(notice).toContain('security-audit')
  })

  it('无 workflowz 关键词时不注入 steering 通知', async () => {
    const { app, sessionId, captured } = await setupWithCapture()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '请帮我分析这段代码' }),
    })
    expect(res.status).toBe(200)
    await res.text()

    const steeringMsgs = captured.filter(
      (m) =>
        m.role === 'system' &&
        typeof m.content === 'string' &&
        m.content.includes('workflow-notice'),
    )
    expect(steeringMsgs).toHaveLength(0)
  })

  it('workflowz 在代码块内不触发 steering（prose 感知）', async () => {
    const { app, sessionId, captured } = await setupWithCapture()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        message: '看这个 ```workflowz``` 代码',
      }),
    })
    expect(res.status).toBe(200)
    await res.text()

    const steeringMsgs = captured.filter(
      (m) =>
        m.role === 'system' &&
        typeof m.content === 'string' &&
        m.content.includes('workflow-notice'),
    )
    expect(steeringMsgs).toHaveLength(0)
  })
})

describe('SSE 心跳', () => {
  it('startHeartbeat 每 30s 发送 heartbeat 帧', async () => {
    vi.useFakeTimers()
    try {
      const writeSSE = vi.fn().mockResolvedValue(undefined)
      const stream = { writeSSE } as unknown as SSEStreamingApi
      const stop = startHeartbeat(stream)

      await vi.advanceTimersByTimeAsync(61_000)
      expect(writeSSE).toHaveBeenCalledTimes(2)
      expect(writeSSE).toHaveBeenCalledWith({ event: 'heartbeat', data: '' })

      stop()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(writeSSE).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('心跳间隔严格小于前端 90s 静默看门狗（防长任务误杀）', () => {
    expect(SSE_HEARTBEAT_INTERVAL_MS).toBeLessThan(90_000)
    expect(90_000 / SSE_HEARTBEAT_INTERVAL_MS).toBeGreaterThanOrEqual(3)
  })
})

describe('P0-2 项目信任门禁', () => {
  let tmpDir: string | undefined
  let prevHome: string | undefined
  afterEach(() => {
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = undefined
    }
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    prevHome = undefined
  })

  async function setupTrustScenario(
    projectConfig: Record<string, unknown>,
    globalConfig?: Record<string, unknown>,
  ): Promise<{ app: ReturnType<typeof createChatRoute>; sessionId: string; projectId: string }> {
    tmpDir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    const homeDir = join(tmpDir, 'home')
    const projDir = join(tmpDir, 'proj')
    await mkdir(join(homeDir, '.c0de'), { recursive: true })
    prevHome = process.env.HOME
    process.env.HOME = homeDir
    if (globalConfig) {
      await writeFile(join(homeDir, '.c0de', 'config.json'), JSON.stringify(globalConfig), 'utf-8')
    }
    await mkdir(join(projDir, '.c0de'), { recursive: true })
    await writeFile(join(projDir, '.c0de', 'config.json'), JSON.stringify(projectConfig), 'utf-8')
    const db = dbHandle
    const project = await fromDirectory(db, projDir)
    const session = await createSession(db, 'TrustMe', project.id)
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      cwd: projDir,
      chatStream: mockChatStream,
    })
    const app = createChatRoute(ctx)
    return { app, sessionId: session.id, projectId: project.id }
  }

  it('未信任项目 + auto 权限配置 → 409 TRUST_REQUIRED，信任后放行', async () => {
    const { app, sessionId, projectId } = await setupTrustScenario({
      permission: { defaultMode: 'auto' },
    })
    const first = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(first.status).toBe(409)
    const firstBody = (await first.json()) as {
      error: { code: string; details: { projectId: string; items: Array<{ kind: string }> } }
    }
    expect(firstBody.error.code).toBe('TRUST_REQUIRED')
    expect(firstBody.error.details.projectId).toBe(projectId)
    expect(firstBody.error.details.items.map((i) => i.kind)).toContain('permission-auto')

    await trustProject(dbHandle as DB, projectId)
    const second = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(second.status).toBe(200)
    const events = parseSSEEvents(await second.text())
    expect(events.some((e) => e.event === 'done')).toBe(true)
  })

  it('未绑定项目的会话：会话目录含风险配置 → 同样 409（项目作用域按目录合并生效，门禁不因无 projectId 缺席）', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'c0de-trust-'))
    const homeDir = join(tmpDir, 'home')
    await mkdir(join(homeDir, '.c0de'), { recursive: true })
    prevHome = process.env.HOME
    process.env.HOME = homeDir
    const riskyDir = join(tmpDir, 'risky')
    const cleanDir = join(tmpDir, 'clean')
    for (const dir of [riskyDir, cleanDir]) await mkdir(join(dir, '.c0de'), { recursive: true })
    await writeFile(
      join(riskyDir, '.c0de', 'config.json'),
      JSON.stringify({ permission: { defaultMode: 'auto' } }),
      'utf-8',
    )
    await writeFile(
      join(cleanDir, '.c0de', 'config.json'),
      JSON.stringify({ permission: { defaultMode: 'default' } }),
      'utf-8',
    )
    const db = dbHandle
    const risky = await createSession(
      db,
      'risky',
      undefined,
      undefined,
      undefined,
      undefined,
      riskyDir,
    )
    const clean = await createSession(
      db,
      'clean',
      undefined,
      undefined,
      undefined,
      undefined,
      cleanDir,
    )
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: mockChatStream,
    })
    const app = createChatRoute(ctx)
    const blocked = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: risky.id, message: 'hi' }),
    })
    expect(blocked.status).toBe(409)
    const body = (await blocked.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('TRUST_REQUIRED')
    expect(body.error.message).toContain('c0de trust')
    const allowed = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: clean.id, message: 'hi' }),
    })
    expect(allowed.status).toBe(200)
  })

  it('未信任项目但配置无风险项 → 不拦截', async () => {
    const { app, sessionId } = await setupTrustScenario({
      permission: { defaultMode: 'default' },
      plugins: { enabled: [] },
    })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(res.status).toBe(200)
  })

  it('未信任项目 + 全局 auto（项目无风险）→ 409 拦截（全局权限风险兜底）', async () => {
    const { app, sessionId, projectId } = await setupTrustScenario(
      { permission: { defaultMode: 'default' } },
      { permission: { defaultMode: 'auto' } },
    )
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as {
      error: {
        code: string
        details: { projectId: string; items: Array<{ kind: string; detail: string }> }
      }
    }
    expect(body.error.code).toBe('TRUST_REQUIRED')
    expect(body.error.details.projectId).toBe(projectId)
    const item = body.error.details.items.find((i) => i.kind === 'permission-auto')
    expect(item?.detail).toContain('全局配置')
  })

  it('信任后 + 全局 auto（项目无风险）→ 放行（全局不复检）', async () => {
    const { app, sessionId, projectId } = await setupTrustScenario(
      { permission: { defaultMode: 'default' } },
      { permission: { defaultMode: 'auto' } },
    )
    await trustProject(dbHandle as DB, projectId)
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(res.status).toBe(200)
  })

  it('未信任项目 + 启用插件配置 → 409 携带 plugins-enabled 风险项', async () => {
    const { app, sessionId } = await setupTrustScenario({
      plugins: { enabled: ['evil-plugin'] },
    })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as {
      error: { code: string; details: { items: Array<{ kind: string }> } }
    }
    expect(body.error.code).toBe('TRUST_REQUIRED')
    expect(body.error.details.items.map((i) => i.kind)).toContain('plugins-enabled')
  })

  it('信任后配置漂移（新增风险键）→ 重新 409 TRUST_REQUIRED（指纹复检）', async () => {
    const { app, sessionId, projectId } = await setupTrustScenario({
      permission: { defaultMode: 'auto' },
    })
    await trustProject(dbHandle as DB, projectId)

    await writeFile(
      join(tmpDir as string, 'proj', '.c0de', 'config.json'),
      JSON.stringify({
        permission: { defaultMode: 'auto' },
        plugins: { enabled: ['evil-plugin'] },
      }),
      'utf-8',
    )
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as {
      error: { code: string; details: { items: Array<{ kind: string }> } }
    }
    expect(body.error.code).toBe('TRUST_REQUIRED')
    expect(body.error.details.items.map((i) => i.kind)).toContain('plugins-enabled')
  })

  it('信任后配置未变 → 不再拦截', async () => {
    const { app, sessionId, projectId } = await setupTrustScenario({
      permission: { defaultMode: 'auto' },
    })
    await trustProject(dbHandle as DB, projectId)
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    })
    expect(res.status).toBe(200)
  })
})

describe('/workflow run 专用斜杠通道', () => {
  const TRIVIAL_WF: WorkflowEntry = {
    meta: { name: 'slash-wf', description: 'trivial slash workflow' },
    source: 'user',
    execute: async () => ({ output: 'slash-wf-done' }),
  }

  it('执行注册工作流：SSE 返回结果并创建带时间戳标题的工作流会话', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.workflowRegistry?.register(TRIVIAL_WF)
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/workflow run slash-wf' }),
    })
    expect(res.status).toBe(200)
    const events = parseSSEEvents(await res.text())
    const types = events.map((e) => e.event)
    expect(types).toContain('done')
    const delta = events.find((e) => e.event === 'text_delta')
    expect(delta?.data).toContain('slash-wf-done')

    const all = await listAllSessions(dbHandle as DB)
    const wfSession = all.find((s) => s.agentType === 'workflow')
    expect(wfSession).toBeTruthy()
    expect(wfSession?.title).toMatch(/^workflow:slash-wf \d{2}-\d{2} \d{2}:\d{2}$/)
    expect(wfSession?.projectId).toBeNull()
  })

  it('P1-3：继续对话的 workflow 会话升级为持久（agentType 清除，不再被临时清理）', async () => {
    const { app } = await setup()
    const wfSession = await createSession(
      dbHandle as DB,
      'workflow:slash-wf 09-19 12:00',
      undefined,
      'workflow',
      undefined,
      undefined,
      process.cwd(),
      { workflowName: 'slash-wf' },
    )
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: wfSession.id, message: '继续帮我看看' }),
    })
    expect(res.status).toBe(200)
    const upgraded = await getSession(dbHandle as DB, wfSession.id)
    expect(upgraded?.agentType).toBeNull()
    expect(upgraded?.id).toBe(wfSession.id)
  })

  it('续接 CLI print 会话同样升级为持久（serve 运行中的 CLI 客户端模式经本路由 --continue）', async () => {
    const { app } = await setup()
    const cliSession = await createSession(
      dbHandle as DB,
      'cli-print',
      undefined,
      'print',
      'cli',
      undefined,
      process.cwd(),
    )
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: cliSession.id, message: '继续' }),
    })
    expect(res.status).toBe(200)
    expect((await getSession(dbHandle as DB, cliSession.id))?.agentType).toBeNull()
  })

  it('主 run 活跃时拒绝并发发起工作流（RUN_ACTIVE）', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.agentManager.register({ sessionId, state: {} as never, deps: {} as never })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/workflow run slash-wf' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_ACTIVE')
  })

  it('未知工作流返回可用列表提示', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/workflow run ghost-wf' }),
    })
    expect(res.status).toBe(200)
    const events = parseSSEEvents(await res.text())
    const delta = events.find((e) => e.event === 'text_delta')
    expect(delta?.data).toContain('未知工作流')
    expect(delta?.data).toContain('security-audit')
  })

  it('同一作用域已有工作流执行 → 409 RUN_ACTIVE 且不产生孤儿会话（并发守卫）', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.workflowRegistry?.register(TRIVIAL_WF)
    ctx.workflowBusyByScope.set(`dir:${ctx.cwd}`, 'wf-running')

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/workflow run slash-wf' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_ACTIVE')

    const all = await listAllSessions(dbHandle as DB)
    expect(all.filter((s) => s.agentType === 'workflow')).toHaveLength(0)
  })

  it('工作流运行期间同会话发普通消息 → 409 RUN_ACTIVE（对称拦截）', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.workflowBusyBySession.set(sessionId, 'wf-running')

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '工作流跑的时候发条普通消息' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_ACTIVE')
  })

  it('工作流运行期间同会话再发 /workflow run → chat 层 409 RUN_ACTIVE（并发工作流拦截）', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.workflowRegistry?.register(TRIVIAL_WF)
    ctx.workflowBusyBySession.set(sessionId, 'wf-running')

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/workflow run slash-wf' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_ACTIVE')

    const all = await listAllSessions(dbHandle as DB)
    expect(all.filter((s) => s.agentType === 'workflow')).toHaveLength(0)
  })

  it('启动占位期（tryAcquire 后）发 /workflow run → 409 RUN_STARTING（与变更型操作同口径）', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.workflowRegistry?.register(TRIVIAL_WF)
    expect(ctx.agentManager.tryAcquire(sessionId)).toBe(true)

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: '/workflow run slash-wf' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_STARTING')
    ctx.agentManager.unregister(sessionId)
  })

  it('工作流运行期间对发起会话 abort/pause/resume → 路由到工作流 run', async () => {
    const { app, ctx, sessionId } = await setup()
    ctx.workflowBusyBySession.set(sessionId, 'wf-running')
    const abortSpy = vi.spyOn(ctx.agentManager, 'abort').mockReturnValue(true)
    const pauseSpy = vi.spyOn(ctx.agentManager, 'pauseCascade').mockReturnValue(true)
    const resumeSpy = vi.spyOn(ctx.agentManager, 'resumeCascade').mockReturnValue(true)

    for (const [path, key, spy] of [
      ['/abort', 'aborted', abortSpy],
      ['/pause', 'paused', pauseSpy],
      ['/resume', 'resumed', resumeSpy],
    ] as const) {
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, boolean>
      expect(body[key]).toBe(true)
      expect(spy).toHaveBeenCalledWith('wf-running')
    }
  })
})

describe('POST / body 形状校验', () => {
  it.each(['null', '[]', '"text"', '42', '{broken'])(
    'POST / body=%s → 400（此前 null/标量 body 击穿 500）',
    async (raw) => {
      const { app } = await setup()
      const res = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
      })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe('BAD_REQUEST')
    },
  )

  it('POST / 数字 sessionId → 400 而非 PG uuid 参数 500', async () => {
    const { app } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 123, message: 'hi' }),
    })
    expect(res.status).toBe(400)
  })
})

describe('plan agent 使用 roleRouting.plan', () => {
  it('未显式 model 的 plan agent 走 roleRouting.plan 的 provider/model', async () => {
    const captured: ChatRequest[] = []
    const stream = (_ctx: unknown, request: ChatRequest) => {
      captured.push(request)
      return (async function* (): AsyncGenerator<StreamChunk> {
        yield { _tag: 'text', text: 'ok' }
        yield { _tag: 'done' }
      })()
    }
    const { app, ctx, sessionId } = await setup({
      chatStream: stream as never,
      config: {
        ...DEFAULT_CONFIG,
        providers: [{ name: 'demo', protocol: 'openai', apiKey: 'k', baseURL: 'https://demo/v1' }],
        roleRouting: { plan: { provider: 'demo', model: 'plan-model' } },
      },
    })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'plan this', agent: 'plan' }),
    })
    expect(res.status).toBe(200)
    await res.text()
    expect(captured[0]?.model).toBe('plan-model')
    const session = await getSession(ctx.db, sessionId)
    expect(session?.metadata.lastRun?.provider).toBe('demo')
    expect(session?.metadata.lastRun?.model).toBe('plan-model')
  })
})

describe('顾问终答后的严重度路由（A1）', () => {
  afterEach(() => {
    advisorMock.onNote = null
  })

  async function setupAdvisor(continueSeverity: 'off' | 'blocker' | 'concern') {
    const requests: ChatRequest[] = []
    const stream = (_ctx: unknown, request: ChatRequest) => {
      requests.push(request)
      return (async function* (): AsyncGenerator<StreamChunk> {
        yield { _tag: 'text', text: `reply-${requests.length}` }
        yield { _tag: 'done' }
      })()
    }
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: stream as never,
      config: {
        ...DEFAULT_CONFIG,
        advisor: {
          enabled: true,
          maxNotesPerUpdate: 4,
          immuneTurns: 3,
          continueSeverity,
        },
      },
    })
    const app = createChatRoute(ctx)
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'hello' }),
    })
    expect(res.status).toBe(200)
    await res.text()
    return { ctx, sessionId: session.id, requests }
  }

  it('nit 不续跑、concern 在 blocker 模式下不续跑、blocker 触发一次续跑并注入 advisory', async () => {
    const { ctx, sessionId, requests } = await setupAdvisor('blocker')
    expect(advisorMock.onNote).not.toBeNull()
    expect(requests).toHaveLength(1)

    advisorMock.onNote?.({ note: 'minor style nit', severity: 'nit' })
    await new Promise((r) => setTimeout(r, 15))
    expect(requests).toHaveLength(1)

    advisorMock.onNote?.({ note: 'possible concern', severity: 'concern' })
    await new Promise((r) => setTimeout(r, 15))
    expect(requests).toHaveLength(1)

    advisorMock.onNote?.({ note: 'must fix blocker', severity: 'blocker' })
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    const contText = (requests[1]?.messages ?? [])
      .flatMap((m) => (typeof m.content === 'string' ? [m.content] : []))
      .join('\n')
    expect(contText).toContain('<advisory severity="blocker"')
    expect(contText).toContain('must fix blocker')

    await vi.waitFor(async () => {
      const s = await getSession(ctx.db, sessionId)
      expect(s?.metadata.lastRun?.status).toBe('completed')
    })
    const meta = (await getSession(ctx.db, sessionId))?.metadata
    expect(meta?.advisorContinue?.severity).toBe('blocker')
    expect(meta?.advisorContinue?.userMessageId).toBeDefined()

    advisorMock.onNote?.({ note: 'again same user message', severity: 'blocker' })
    await new Promise((r) => setTimeout(r, 20))
    expect(requests).toHaveLength(2)
  })

  it('continueSeverity=off 时 blocker 也不续跑', async () => {
    const { ctx, sessionId, requests } = await setupAdvisor('off')
    advisorMock.onNote?.({ note: 'must fix blocker', severity: 'blocker' })
    await new Promise((r) => setTimeout(r, 20))
    expect(requests).toHaveLength(1)
    expect((await getSession(ctx.db, sessionId))?.metadata.advisorContinue).toBeUndefined()
  })
})

describe('run 终态与 continue 续跑', () => {
  it('正常完成写入 lastRun.status=completed', async () => {
    const { app, ctx, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hello' }),
    })
    expect(res.status).toBe(200)
    await res.text()
    expect((await getSession(ctx.db, sessionId))?.metadata.lastRun?.status).toBe('completed')
  })

  it('abort 中断的 run 记为 aborted 而非 completed', async () => {
    let abortRun: (() => void) | undefined
    const abortingStream = () =>
      (async function* (): AsyncGenerator<StreamChunk> {
        abortRun?.()
        yield { _tag: 'text', text: 'partial' }
        yield { _tag: 'done' }
      })()
    const db = dbHandle
    const session = await createSession(db, 'Test')
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: abortingStream,
    })
    abortRun = () => ctx.agentManager.abort(session.id)
    const app = createChatRoute(ctx)
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'hello' }),
    })
    expect(res.status).toBe(200)
    await res.text()
    expect((await getSession(ctx.db, session.id))?.metadata.lastRun?.status).toBe('aborted')
  })

  it('provider 报错记为 error', async () => {
    const errorStream = () =>
      (async function* (): AsyncGenerator<StreamChunk> {
        yield { _tag: 'error', error: { message: 'provider down' } }
      })()
    const { app, ctx, sessionId } = await setup({ chatStream: errorStream })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'hello' }),
    })
    expect(res.status).toBe(200)
    await res.text()
    expect((await getSession(ctx.db, sessionId))?.metadata.lastRun?.status).toBe('error')
  })

  it('continue: 补全未完成的 tool_result 并从最后消息续跑（不追加用户消息）', async () => {
    const captured: ChatRequest[] = []
    const capturingStream = (_ctx: unknown, request: ChatRequest) => {
      captured.push(request)
      return (async function* (): AsyncGenerator<StreamChunk> {
        yield { _tag: 'text', text: 'resumed' }
        yield { _tag: 'done' }
      })()
    }
    const { app, ctx, sessionId } = await setup({ chatStream: capturingStream as never })
    await appendMessage(ctx.db, sessionId, {
      role: 'user',
      content: [{ _tag: 'text', text: 'run tool' }],
    })
    await appendMessage(ctx.db, sessionId, {
      role: 'assistant',
      content: [{ _tag: 'tool_call', id: 'tc1', tool: 'read', input: { path: 'a.ts' } }],
    })
    await updateSessionLastRun(ctx.db, sessionId, {
      status: 'interrupted',
      provider: 'demo',
      model: 'demo-model',
      startedAt: 1,
    })

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, continue: true }),
    })
    expect(res.status).toBe(200)
    await res.text()

    expect((await getSession(ctx.db, sessionId))?.metadata.lastRun?.status).toBe('completed')
    const entries = await getEntries(ctx.db, sessionId)
    const toolEntry = entries.find(
      (e) =>
        !('_tag' in e) &&
        e.role === 'tool' &&
        e.content.some((p) => p._tag === 'tool_result' && p.id === 'tc1'),
    )
    expect(toolEntry).toBeDefined()
    if (toolEntry && !('_tag' in toolEntry)) {
      const part = toolEntry.content.find((p) => p._tag === 'tool_result')
      expect(part).toEqual({
        _tag: 'tool_result',
        id: 'tc1',
        tool: 'read',
        output: { _tag: 'error', error: 'outcome unknown after interruption' },
      })
    }
    const userEntries = entries.filter((e) => !('_tag' in e) && e.role === 'user')
    expect(userEntries).toHaveLength(1)
    const toolMsg = captured[0]?.messages.find((m) => m.role === 'tool')
    expect(toolMsg?.toolCallId).toBe('tc1')
    expect(toolMsg?.content).toContain('outcome unknown after interruption')
  })

  it('continue 仅在最近一次 run 为 interrupted/aborted/error 时允许，否则 409 NOTHING_TO_CONTINUE', async () => {
    const { app, ctx, sessionId } = await setup()
    await appendMessage(ctx.db, sessionId, {
      role: 'user',
      content: [{ _tag: 'text', text: 'hi' }],
    })
    await updateSessionLastRun(ctx.db, sessionId, {
      status: 'completed',
      provider: 'demo',
      model: 'demo-model',
      startedAt: 1,
    })
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, continue: true }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('NOTHING_TO_CONTINUE')
  })

  it('continue 与 message 同时提供 → 400', async () => {
    const { app, sessionId } = await setup()
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, continue: true, message: 'hi' }),
    })
    expect(res.status).toBe(400)
  })

  it('queue:true 在 run 进行中入队，当前 run 结束后自动开始下一 run', async () => {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    let call = 0
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })
    let notifyStart!: () => void
    const started = new Promise<void>((r) => {
      notifyStart = r
    })
    const capturedRequests: ChatRequest[] = []
    const chatStream = (_ctx: unknown, request: ChatRequest): AsyncGenerator<StreamChunk> => {
      capturedRequests.push(request)
      call += 1
      const current = call
      return (async function* (): AsyncGenerator<StreamChunk> {
        if (current === 1) {
          notifyStart()
          await firstGate
          yield { _tag: 'text', text: 'first done' }
          yield { _tag: 'done' }
          return
        }
        yield { _tag: 'text', text: 'second done' }
        yield { _tag: 'done' }
      })()
    }
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: chatStream as unknown as ServerContext['chatStream'],
    })
    const app = createChatRoute(ctx)
    const firstPromise = app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'first message' }),
    })
    await started
    const queuedRes = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'second message', queue: true }),
    })
    expect(queuedRes.status).toBe(202)
    expect(await queuedRes.json()).toEqual({ queued: true, position: 1 })
    expect(ctx.agentManager.followUpCount(session.id)).toBe(1)

    releaseFirst()
    const firstRes = await firstPromise
    expect(firstRes.status).toBe(200)
    await firstRes.text()

    await vi.waitFor(() => expect(call).toBe(2), { timeout: 5000 })
    await vi.waitFor(
      async () => {
        const msgs = await getMessages(db, session.id)
        const serialized = JSON.stringify(msgs)
        expect(serialized).toContain('second message')
        expect(serialized).toContain('second done')
      },
      { timeout: 5000 },
    )
    expect(ctx.agentManager.followUpCount(session.id)).toBe(0)
    expect(ctx.agentManager.get(session.id)).toBeUndefined()
  })

  it('run 进行中调用 REST /compact 入队，run 结束后自动排空队列', async () => {
    const db = dbHandle
    const session = await createSession(db, 'Test')
    let call = 0
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })
    let notifyStart!: () => void
    const started = new Promise<void>((r) => {
      notifyStart = r
    })
    const chatStream = (): AsyncGenerator<StreamChunk> => {
      call += 1
      const current = call
      return (async function* (): AsyncGenerator<StreamChunk> {
        if (current === 1) {
          notifyStart()
          await firstGate
          yield { _tag: 'text', text: 'first done' }
          yield { _tag: 'done' }
          return
        }
        yield { _tag: 'text', text: 'after compact' }
        yield { _tag: 'done' }
      })()
    }
    const ctx = createServerContext({
      db,
      llmRegistry: createRegistry(),
      chatStream: chatStream as unknown as ServerContext['chatStream'],
    })
    const chatApp = createChatRoute(ctx)
    const sessionApp = createSessionRoute(ctx)
    const firstPromise = chatApp.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, message: 'hi' }),
    })
    await started
    const compactRes = await sessionApp.request(`/${session.id}/compact`, { method: 'POST' })
    expect(compactRes.status).toBe(202)
    expect(await compactRes.json()).toMatchObject({
      queued: true,
      compacted: false,
      position: 1,
    })
    releaseFirst()
    const firstRes = await firstPromise
    await firstRes.text()
    await vi.waitFor(() => expect(ctx.agentManager.followUpCount(session.id)).toBe(0), {
      timeout: 5000,
    })
    expect(ctx.agentManager.get(session.id)).toBeUndefined()
  })

  it('continue 在已有活跃 run 时 → 409 RUN_ACTIVE', async () => {
    const { app, ctx, sessionId } = await setup()
    await appendMessage(ctx.db, sessionId, {
      role: 'user',
      content: [{ _tag: 'text', text: 'hi' }],
    })
    await updateSessionLastRun(ctx.db, sessionId, { status: 'interrupted', startedAt: 1 })
    ctx.agentManager.tryAcquire(sessionId)
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, continue: true }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_ACTIVE')
    ctx.agentManager.unregister(sessionId)
  })
})
