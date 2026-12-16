import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../db/client.js'
import { projects, usageEvents } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import type { Registry } from '../llm/registry.js'
import { createSession, getSession } from '../session/session.js'
import type { ChatRequest, LlmCallUsage, LlmUsageListener } from '../shared/types/llm.js'
import { type Config, DEFAULT_CONFIG } from './config.js'
import { buildRegistryFromConfig } from './provider-registry.js'
import { DEFAULT_SESSION_TITLE, generateSessionTitle, isDefaultTitle } from './title.js'

/** 可注入的 fake chat：返回预设文本并记录收到的 provider/model。 */
function fakeChat(text: string, captured: { provider?: string; model?: string } = {}) {
  return async (
    _ctx: unknown,
    _request: ChatRequest,
    options: { provider: string; model: string },
  ): Promise<string> => {
    captured.provider = options.provider
    captured.model = options.model
    return text
  }
}

/** 抛错的 fake chat，用于验证错误被吞掉。 */
function throwingChat(error: unknown = new Error('boom')) {
  return async (): Promise<string> => {
    throw error
  }
}

/** 上报用量后返回预设文本的 fake chat：第 4 参 hooks.onUsage 是侧信道记账入口。 */
function usageReportingChat(text: string, usage: LlmCallUsage) {
  return async (
    _ctx: unknown,
    _request: ChatRequest,
    _options: { provider: string; model: string },
    hooks?: { onUsage?: LlmUsageListener },
  ): Promise<string> => {
    hooks?.onUsage?.(usage)
    return text
  }
}

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    providers: [],
    defaultProvider: 'openai',
    defaultModel: 'gpt-4o',
    roleRouting: {},
    fallback: { enabled: false, maxRetries: 0, retryDelay: 0 },
    compaction: { enabled: false, threshold: 0.8, reserveTokens: 8000, keepRecentTokens: 4000 },
    tools: { enabled: ['*'], disabled: [] },
    plugins: { enabled: [] },
    mcpServers: [],
    slashCommands: { enabled: ['*'] },
    theme: 'system',
    ...overrides,
  } as Config
}

let db: DB

beforeEach(async () => {})

beforeAll(async () => {
  db = await createTestDB()
})
afterAll(async () => {
  await db.close()
})
afterEach(async () => {
  await resetTestDB(db)
})

describe('isDefaultTitle', () => {
  it('matches the default placeholder', () => {
    expect(isDefaultTitle(DEFAULT_SESSION_TITLE)).toBe(true)
    expect(isDefaultTitle('New Session')).toBe(true)
  })

  it('rejects any other title', () => {
    expect(isDefaultTitle('Refactoring auth')).toBe(false)
    expect(isDefaultTitle('')).toBe(false)
  })
})

describe('generateSessionTitle', () => {
  it('persists a cleaned title from the first user message', async () => {
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await generateSessionTitle(
      { db, llmRegistry: {} as Registry, config: makeConfig(), chatFn: fakeChat('Fix login bug') },
      session.id,
      'Help me fix the login 500 error',
      'openai',
      'gpt-4o',
    )
    const updated = await getSession(db, session.id)
    expect(updated?.title).toBe('Fix login bug')
    expect(updated?.title).not.toBe(DEFAULT_SESSION_TITLE)
  })

  it('strips <think> tags from reasoning-model output', async () => {
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await generateSessionTitle(
      {
        db,
        llmRegistry: {} as Registry,
        config: makeConfig(),
        chatFn: fakeChat('<think>pondering</think>\nAuth refresh token support'),
      },
      session.id,
      'add refresh token to auth',
      'openai',
      'gpt-4o',
    )
    const updated = await getSession(db, session.id)
    expect(updated?.title).toBe('Auth refresh token support')
  })

  it('takes the first non-empty trimmed line', async () => {
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await generateSessionTitle(
      {
        db,
        llmRegistry: {} as Registry,
        config: makeConfig(),
        chatFn: fakeChat('  \n\n  Rate limiting\n  \nimplementation  '),
      },
      session.id,
      'implement rate limiting',
      'openai',
      'gpt-4o',
    )
    const updated = await getSession(db, session.id)
    expect(updated?.title).toBe('Rate limiting')
  })

  it('truncates titles exceeding 100 characters with an ellipsis', async () => {
    const longTitle = 'A'.repeat(150)
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await generateSessionTitle(
      { db, llmRegistry: {} as Registry, config: makeConfig(), chatFn: fakeChat(longTitle) },
      session.id,
      'some long task',
      'openai',
      'gpt-4o',
    )
    const updated = await getSession(db, session.id)
    expect(updated?.title.length).toBe(100)
    expect(updated?.title.endsWith('...')).toBe(true)
    expect(updated?.title.startsWith('AAAA')).toBe(true)
  })

  // 回归：slice(0, 97) 按 UTF-16 码元硬切——截断点落在 emoji 代理对中间时
  // 标题带孤立代理码元入库，渲染/序列化后损坏为 U+FFFD。
  it('does not split surrogate pairs when truncating long titles', async () => {
    // 96 A + 😀(2 码元) + CCC = 101 码元；截断点 97 恰好拆开代理对
    const raw = `${'A'.repeat(96)}😀CCC`
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await generateSessionTitle(
      { db, llmRegistry: {} as Registry, config: makeConfig(), chatFn: fakeChat(raw) },
      session.id,
      'hi',
      'openai',
      'gpt-4o',
    )
    const updated = await getSession(db, session.id)
    expect(updated?.title).toBe(`${'A'.repeat(96)}...`)
    expect(updated?.title.length).toBeLessThanOrEqual(100)
  })

  it('leaves the title untouched when the model returns empty', async () => {
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await generateSessionTitle(
      { db, llmRegistry: {} as Registry, config: makeConfig(), chatFn: fakeChat('   ') },
      session.id,
      'hello',
      'openai',
      'gpt-4o',
    )
    const updated = await getSession(db, session.id)
    expect(updated?.title).toBe(DEFAULT_SESSION_TITLE)
  })

  it('leaves the title untouched when output is only whitespace/newlines', async () => {
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await generateSessionTitle(
      { db, llmRegistry: {} as Registry, config: makeConfig(), chatFn: fakeChat('\n\t  \n') },
      session.id,
      'hi',
      'openai',
      'gpt-4o',
    )
    const updated = await getSession(db, session.id)
    expect(updated?.title).toBe(DEFAULT_SESSION_TITLE)
  })

  it('falls back to message-derived title when chat fails (never throws)', async () => {
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    await expect(
      generateSessionTitle(
        { db, llmRegistry: {} as Registry, config: makeConfig(), chatFn: throwingChat() },
        session.id,
        'refactor the auth module',
        'openai',
        'gpt-4o',
      ),
    ).resolves.toBeUndefined()
    const updated = await getSession(db, session.id)
    // P2-12：标题生成失败时回退到首条消息摘要，避免列表出现大量 "New Session"
    expect(updated?.title).toBe('refactor the auth module')
  })

  it('prefers the smol role when configured', async () => {
    const captured: { provider?: string; model?: string } = {}
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    const config = makeConfig({
      defaultProvider: 'openai',
      defaultModel: 'gpt-4o',
      roleRouting: { smol: { provider: 'deepseek', model: 'deepseek-chat' } },
    })
    await generateSessionTitle(
      { db, llmRegistry: {} as Registry, config, chatFn: fakeChat('Smol title', captured) },
      session.id,
      'task',
      'openai',
      'gpt-4o',
    )
    expect(captured.provider).toBe('deepseek')
    expect(captured.model).toBe('deepseek-chat')
  })

  it('falls back to the chat provider/model when smol is not configured', async () => {
    const captured: { provider?: string; model?: string } = {}
    const session = await createSession(db, DEFAULT_SESSION_TITLE)
    const config = makeConfig({
      defaultProvider: 'openai',
      defaultModel: 'gpt-4o',
      roleRouting: {},
    })
    await generateSessionTitle(
      { db, llmRegistry: {} as Registry, config, chatFn: fakeChat('Chat model title', captured) },
      session.id,
      'task',
      'deepseek',
      'deepseek-chat',
    )
    expect(captured.provider).toBe('deepseek')
    expect(captured.model).toBe('deepseek-chat')
  })

  // 标题调用计入成本账本（侧信道记账）：chat 的 onUsage → usage_events，归属
  // 会话与项目、按配置价目计价；落账 fire-and-forget，不阻塞标题落库也不抛错。
  it('标题调用的用量写入 usage_events（归属会话/项目，按配置价目计价）', async () => {
    await db.db.insert(projects).values({ id: 'proj-title', worktree: '/tmp/proj-title' })
    const registry = buildRegistryFromConfig({
      ...DEFAULT_CONFIG,
      providers: [
        {
          name: 'openai',
          protocol: 'openai',
          apiKey: 'k',
          baseURL: 'https://demo.example/v1',
          models: { 'gpt-4o': { costPer1kInput: 1, costPer1kOutput: 2 } },
        },
      ],
    })
    const session = await createSession(db, DEFAULT_SESSION_TITLE, 'proj-title')
    await generateSessionTitle(
      {
        db,
        llmRegistry: registry,
        config: makeConfig(),
        projectId: 'proj-title',
        chatFn: usageReportingChat('Ledgered title', {
          provider: 'openai',
          model: 'gpt-4o',
          inputTokens: 1000,
          outputTokens: 500,
        }),
      },
      session.id,
      'hi',
      'openai',
      'gpt-4o',
    )
    expect((await getSession(db, session.id))?.title).toBe('Ledgered title')
    await vi.waitFor(async () => {
      const rows = await db.db
        .select()
        .from(usageEvents)
        .where(eq(usageEvents.sessionId, session.id))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        provider: 'openai',
        model: 'gpt-4o',
        projectId: 'proj-title',
        inputTokens: 1000,
        outputTokens: 500,
      })
      // 1000/1000×$1 + 500/1000×$2 = $2
      expect(rows[0]?.cost).toBeCloseTo(2, 6)
    })
  })
})
