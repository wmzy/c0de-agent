import { getEventListeners } from 'node:events'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { collectAssistantText } from '../../core/loop/stream-collect.js'
import { testConfig } from '../../core/test-utils.js'
import type { DB } from '../../db/client.js'
import { sessionEntries, sessions } from '../../db/schema.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import type { ChatOptions, ProviderContext } from '../../llm/index.js'
import { createSession } from '../../session/session.js'
import { softDeleteSession } from '../../session/trash.js'
import type { AgentEvent } from '../../shared/types/agent.js'
import type { Config } from '../../shared/types/config.js'
import type { ChatRequest, StreamChunk } from '../../shared/types/llm.js'
import { buildAgentDeps } from '../deps.js'
import { runPrintMode } from './print.js'

let db: DB
beforeAll(async () => {
  db = await createTestDB()
})
afterAll(async () => {
  await db.close()
})
afterEach(async () => {
  await resetTestDB(db)
})

const config = testConfig()

function mockChatStream(chunks: StreamChunk[]) {
  return async function* (
    _ctx: ProviderContext,
    _req: ChatRequest,
    _opts: ChatOptions,
  ): AsyncGenerator<StreamChunk> {
    for (const c of chunks) yield c
  }
}

describe('collectAssistantText', () => {
  it('concatenates text_delta events', () => {
    const events: AgentEvent[] = [
      { _tag: 'text_delta', text: 'Hello' },
      { _tag: 'text_delta', text: ' world' },
      { _tag: 'done' },
    ]
    expect(collectAssistantText(events)).toBe('Hello world')
  })

  it('ignores non-text events', () => {
    const events: AgentEvent[] = [{ _tag: 'thinking', text: 'hmm' }, { _tag: 'done' }]
    expect(collectAssistantText(events)).toBe('')
  })
})

describe('runPrintMode', () => {
  it('returns assistant text from agent run', async () => {
    const chatStream = mockChatStream([{ _tag: 'text', text: 'Hi there' }, { _tag: 'done' }])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    const out = await runPrintMode(config, 'ping', deps, { onEvent: () => {} })
    expect(out).toBe('Hi there')
  })

  it('--continue 续聊复用既有 sessionId（不新建会话，消息追加到同一会话）', async () => {
    const chatStream = mockChatStream([{ _tag: 'text', text: 'ok' }, { _tag: 'done' }])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })

    await runPrintMode(config, 'first question', deps, { onEvent: () => {} })
    const created = await db.db.select({ id: sessions.id }).from(sessions)
    expect(created).toHaveLength(1)
    const sessionId = created[0]?.id ?? ''
    const entriesAfterFirst = await db.db
      .select({ id: sessionEntries.id })
      .from(sessionEntries)
      .where(eq(sessionEntries.sessionId, sessionId))

    await runPrintMode(config, 'follow up', deps, { sessionId, onEvent: () => {} })
    const afterContinue = await db.db.select({ id: sessions.id }).from(sessions)
    expect(afterContinue).toHaveLength(1)
    expect(afterContinue[0]?.id).toBe(sessionId)
    const entriesAfterSecond = await db.db
      .select({ id: sessionEntries.id })
      .from(sessionEntries)
      .where(eq(sessionEntries.sessionId, sessionId))
    expect(entriesAfterSecond.length).toBeGreaterThan(entriesAfterFirst.length)
  })

  it('--continue 非 uuid 输入 → 报 session not found，不泄漏原始 SQL 错误', async () => {
    const chatStream = mockChatStream([])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    await expect(runPrintMode(config, 'hi', deps, { sessionId: 'not-a-uuid' })).rejects.toThrow(
      'session not found: not-a-uuid',
    )
  })

  it('--continue 合法 uuid 但会话不存在 → 同样报 session not found（与非法输入同语义）', async () => {
    const chatStream = mockChatStream([])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    await expect(
      runPrintMode(config, 'hi', deps, { sessionId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toThrow('session not found: 00000000-0000-4000-8000-000000000000')
  })

  it('--continue 指向回收站（已删除）会话 → 拒绝续接并给出恢复途径', async () => {
    const chatStream = mockChatStream([{ _tag: 'text', text: 'ok' }, { _tag: 'done' }])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    await runPrintMode(config, 'first', deps, { onEvent: () => {} })
    const [row] = await db.db.select({ id: sessions.id }).from(sessions)
    const sessionId = row?.id ?? ''
    expect(sessionId).toBeTruthy()
    expect(await softDeleteSession(db, sessionId)).toBe(true)
    await expect(
      runPrintMode(config, 'hi', deps, { sessionId, onEvent: () => {} }),
    ).rejects.toThrow(/回收站/)
  })

  it('P2-6：--continue 会话 worktree 与 cwd 不一致 → 拒绝并给出切换目录指引', async () => {
    const chatStream = mockChatStream([])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    const session = await createSession(
      db,
      'bound-elsewhere',
      undefined,
      undefined,
      'cli',
      undefined,
      '/some/other/project',
    )
    await expect(
      runPrintMode(config, 'hi', deps, { sessionId: session.id, onEvent: () => {} }),
    ).rejects.toThrow(/工作目录.*不一致/)
  })

  it('P2-6：--continue 会话无 worktree（孤儿/无项目）→ 不拦截', async () => {
    const chatStream = mockChatStream([{ _tag: 'text', text: 'ok' }, { _tag: 'done' }])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    const session = await createSession(db, 'no-worktree', undefined, undefined, 'cli')
    const text = await runPrintMode(config, 'hi', deps, { sessionId: session.id })
    expect(text).toBe('ok')
  })

  it('未配置 provider 时给出引导性报错（不裸抛 NoRoute）', async () => {
    const chatStream = mockChatStream([])
    const bareConfig: Config = { ...config, providers: [] }
    const deps = await buildAgentDeps(bareConfig, { db, cwd: process.cwd(), chatStream })
    await expect(runPrintMode(bareConfig, 'hi', deps)).rejects.toThrow(/未配置可用的 AI 服务/)
  })

  it('provider 名不匹配 → 列出已配置服务并指引修正 defaultProvider', async () => {
    const chatStream = mockChatStream([])
    const mismatched: Config = { ...config, defaultProvider: 'openai' }
    const deps = await buildAgentDeps(mismatched, { db, cwd: process.cwd(), chatStream })
    await expect(runPrintMode(mismatched, 'hi', deps)).rejects.toThrow(/未找到名为「openai」/)
    await expect(runPrintMode(mismatched, 'hi', deps)).rejects.toThrow(/已配置：demo/)
    await expect(runPrintMode(mismatched, 'hi', deps)).rejects.toThrow(/defaultProvider/)
  })

  it('模型不在 provider 声明清单 → 列出可用模型并指引 --model', async () => {
    const chatStream = mockChatStream([])
    const withModels: Config = {
      ...config,
      providers: [
        {
          name: 'demo',
          protocol: 'openai',
          apiKey: 'k',
          baseURL: 'https://demo/v1',
          models: { 'demo-model': {}, 'demo-model-fast': {} },
        },
      ],
      defaultModel: 'demo-other',
    }
    const deps = await buildAgentDeps(withModels, { db, cwd: process.cwd(), chatStream })
    await expect(runPrintMode(withModels, 'hi', deps)).rejects.toThrow(/demo-other/)
    await expect(runPrintMode(withModels, 'hi', deps)).rejects.toThrow(/demo-model-fast/)
    await expect(runPrintMode(withModels, 'hi', deps)).rejects.toThrow(/--model/)
  })

  it('正常完成的 run 终结后摘除 abort 桥接监听器（不钉住 agent state）', async () => {
    const chatStream = mockChatStream([{ _tag: 'text', text: 'ok' }, { _tag: 'done' }])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    const controller = new AbortController()
    await runPrintMode(config, 'hi', deps, { abortSignal: controller.signal })
    expect(getEventListeners(controller.signal, 'abort').length).toBe(0)
  })

  it('run 期间触发 abort → 抛「已中止」且监听器不残留', async () => {
    const chatStream = mockChatStream([{ _tag: 'text', text: 'partial' }])
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream })
    const controller = new AbortController()
    const run = runPrintMode(config, 'hi', deps, { abortSignal: controller.signal })
    controller.abort()
    await expect(run).rejects.toThrow(/已中止/)
    expect(getEventListeners(controller.signal, 'abort').length).toBe(0)
  })
})
