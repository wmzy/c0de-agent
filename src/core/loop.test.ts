import { getEventListeners } from 'node:events'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../db/client.js'
import { projects, sessions, usageEvents } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import * as provider from '../llm/provider.js'
import { createRegistry, registerProvider } from '../llm/registry.js'
import { createHookRunner } from '../plugins/hooks.js'
import type { HookRunner } from '../plugins/types.js'
import { archiveOriginalEntries } from '../session/archive.js'
import { appendMessage, createSession, getMessages, getSession } from '../session/index.js'
import { getLLMSegments } from '../session/segments.js'
import { consumeBudgetPauseMarker } from '../session/session.js'
import { generateId } from '../shared/index.js'
import type { AgentEvent, AgentState, AgentStatus } from '../shared/types/agent.js'
import type { ChatRequest, StreamChunk } from '../shared/types/llm.js'
import type { Message, Session, SessionMetadata } from '../shared/types/message.js'
import { createStreamRuleChecker } from '../stream-rules/index.js'
import { editTool } from '../tools/builtin/edit.js'
import { createDefaultRegistry, createToolRegistry } from '../tools/index.js'
import { autoAllowChecker } from '../tools/permission.js'
import { listTools } from '../tools/registry.js'
import { createAgent, pauseAgent } from './agent.js'
import { BUILTIN_AGENTS, createAgentRegistry } from './agents/index.js'
import { DEFAULT_CONFIG } from './config.js'
import type { LoopDeps } from './loop.js'
import { agentLoop, compactContext, runSubAgent, runSubAgents } from './loop.js'
import { getToolMetrics, recordToolMetrics } from './metrics.js'
import { createPromptRegistry, registerPromptSection } from './prompt-registry.js'
import { buildRegistryFromConfig } from './provider-registry.js'
import { testConfig } from './test-utils.js'

function mockTextStream(text: string): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield { _tag: 'text', text } as const
    yield { _tag: 'done' } as const
  }
  return gen()
}

function mockEmptyStream(): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield { _tag: 'done' } as const
  }
  return gen()
}

function mockSummaryStream(summary = 'Compacted summary'): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield { _tag: 'text', text: summary } as const
    yield { _tag: 'done' } as const
  }
  return gen()
}

let mockTurn = 0
function mockToolThenTextStream(): AsyncGenerator<StreamChunk> {
  const turn = mockTurn
  mockTurn++
  async function* gen() {
    if (turn === 0) {
      yield { _tag: 'tool_call_start', id: 'tc1', name: 'read' } as const
      yield {
        _tag: 'tool_call_end',
        id: 'tc1',
        argumentsFinal: JSON.stringify({ path: 'package.json' }),
      } as const
      yield { _tag: 'done' } as const
    } else {
      yield { _tag: 'text', text: 'Done reading.' } as const
      yield { _tag: 'done' } as const
    }
  }
  return gen()
}

function mockBadJsonToolThenTextStream(): AsyncGenerator<StreamChunk> {
  const turn = mockTurn
  mockTurn++
  async function* gen() {
    if (turn === 0) {
      yield { _tag: 'tool_call_start', id: 'tc1', name: 'grep' } as const
      yield {
        _tag: 'tool_call_end',
        id: 'tc1',
        argumentsFinal: JSON.stringify({
          _parseError: 'Unexpected end of JSON input',
          _raw: '{"pattern": "',
        }),
      } as const
      yield { _tag: 'done' } as const
    } else {
      yield { _tag: 'text', text: 'Recovered.' } as const
      yield { _tag: 'done' } as const
    }
  }
  return gen()
}

function mockLengthTruncatedStream(): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield { _tag: 'text', text: '这是一段被截断的回答' } as const
    yield { _tag: 'done', finishReason: 'length' } as const
  }
  return gen()
}

function mockOverflowThenTextStream(): AsyncGenerator<StreamChunk> {
  const turn = mockTurn
  mockTurn++
  async function* gen() {
    if (turn === 0) {
      yield {
        _tag: 'error',
        error: { message: 'prompt is too long', classification: 'context-overflow' },
      } as const
    } else {
      yield { _tag: 'text', text: 'Recovered after compaction.' } as const
      yield { _tag: 'done' } as const
    }
  }
  return gen()
}

function mockOverflowOnlyStream(): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield {
      _tag: 'error',
      error: { message: 'prompt is too long', classification: 'context-overflow' },
    } as const
  }
  return gen()
}

function mockTwoToolThenTextStream(): AsyncGenerator<StreamChunk> {
  const turn = mockTurn
  mockTurn++
  async function* gen() {
    if (turn < 2) {
      yield { _tag: 'tool_call_start', id: `tc${turn}`, name: 'read' } as const
      yield {
        _tag: 'tool_call_end',
        id: `tc${turn}`,
        argumentsFinal: JSON.stringify({ path: 'package.json' }),
      } as const
      yield { _tag: 'done' } as const
    } else {
      yield { _tag: 'text', text: 'Done reading.' } as const
      yield { _tag: 'done' } as const
    }
  }
  return gen()
}

function makeMockDeps(db: LoopDeps['db'], streamFn: () => AsyncGenerator<StreamChunk>): LoopDeps {
  return {
    db,
    llmRegistry: {} as LoopDeps['llmRegistry'],
    toolRegistry: createDefaultRegistry(),
    permission: autoAllowChecker,
    config: DEFAULT_CONFIG,
    cwd: process.cwd(),
    chatStream: streamFn as unknown as LoopDeps['chatStream'],
    agentRegistry: makeAgentRegistry(),
  }
}

function makeMockDepsWithHooks(
  db: LoopDeps['db'],
  streamFn: () => AsyncGenerator<StreamChunk>,
  hookRunner: HookRunner,
): LoopDeps {
  return {
    db,
    llmRegistry: {} as LoopDeps['llmRegistry'],
    toolRegistry: createDefaultRegistry(),
    permission: autoAllowChecker,
    config: DEFAULT_CONFIG,
    cwd: process.cwd(),
    chatStream: streamFn as unknown as LoopDeps['chatStream'],
    hookRunner,
    agentRegistry: makeAgentRegistry(),
  }
}

function makeAgentRegistry() {
  const reg = createAgentRegistry()
  for (const def of BUILTIN_AGENTS) reg.register(def)
  return reg
}

function makeState(session: Session, messages: Message[]): AgentState {
  return {
    id: 'agent1',
    session,
    messages,
    tools: [],
    config: {
      provider: 'mock',
      model: 'mock',
      tools: ['read'],
      plugins: [],
      maxTurns: 10,
    },
    status: { _tag: 'idle' },
    abortController: new AbortController(),
    steeringQueue: [],
    segments: [],
    tokenBudget: {
      total: 100_000,
      reserved: 20_000,
      available: 80_000,
      historyBudget: 60_000,
      used: 0,
      keepRecent: 10_000,
    },
    calibrationFactor: 1.0,
    todoPhases: [],
  }
}

let db: DB
let session: Session

beforeAll(async () => {
  db = await createTestDB()
})
afterAll(async () => {
  await db.close()
})
afterEach(async () => {
  await resetTestDB(db)
})

beforeEach(async () => {
  mockTurn = 0
  session = await createSession(db, 'test')
  await appendMessage(db, session.id, {
    role: 'user',
    content: [{ _tag: 'text', text: 'Hello' }],
  })
})

async function seedProjectSession(): Promise<void> {
  await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
  session = await createSession(db, 'test', 'proj-1')
  await appendMessage(db, session.id, { role: 'user', content: [{ _tag: 'text', text: 'Hello' }] })
}

async function recordUsage(usage: {
  projectId: string | null
  inputTokens: number
  outputTokens?: number
  cost: number | null
}): Promise<void> {
  await db.db.insert(usageEvents).values({
    callId: generateId(),
    projectId: usage.projectId,
    provider: 'mock',
    model: 'mock',
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens ?? 0,
    cacheRead: 0,
    cost: usage.cost,
    timestamp: Date.now(),
  })
}

describe('agentLoop', () => {
  it('discards and retries the turn when a stream rule matches', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const seenRequests: Array<{ messages: { role: string; content: string }[] }> = []
    let call = 0
    const streamFn = (
      _ctx: unknown,
      request: { messages: { role: string; content: string }[] },
    ): AsyncGenerator<StreamChunk> => {
      seenRequests.push(request)
      const turn = call
      call += 1
      async function* gen() {
        if (turn === 0) {
          yield { _tag: 'text', text: '用 Box::leak 就行' } as const
          yield { _tag: 'done' } as const
        } else {
          yield { _tag: 'text', text: '改用 Arc<str>。' } as const
          yield { _tag: 'done' } as const
        }
      }
      return gen()
    }
    const deps: LoopDeps = {
      ...makeMockDeps(db, undefined as unknown as () => AsyncGenerator<StreamChunk>),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
      streamRuleChecker: createStreamRuleChecker([
        {
          name: 'box-leak',
          conditions: [/Box::leak/],
          scope: 'text',
          repeatMode: 'always',
          repeatGap: 1,
          body: '不要在生产路径使用 Box::leak。',
          source: 'test',
        },
      ]),
    }
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    const discard = events.find((e) => e._tag === 'stream_discarded')
    expect(discard && discard._tag === 'stream_discarded' ? discard.ruleName : null).toBe(
      'box-leak',
    )
    expect(events.some((e) => e._tag === 'done')).toBe(true)
    expect(call).toBe(2)
    const second = seenRequests[1]?.messages ?? []
    expect(second.some((m) => m.content.includes('用 Box::leak 就行'))).toBe(false)
    expect(
      second.some((m) => m.role === 'system' && m.content.includes('stream-rule name="box-leak"')),
    ).toBe(true)
    const final = await getMessages(db, session.id)
    expect(final.some((m) => JSON.stringify(m.content).includes('用 Box::leak 就行'))).toBe(false)
  })

  it('emits text_delta and done for a simple text response', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('Hello back!'))
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(events.some((e) => e._tag === 'text_delta' && e.text === 'Hello back!')).toBe(true)
    expect(events.some((e) => e._tag === 'done')).toBe(true)
    expect(events.some((e) => e._tag === 'llm_detail')).toBe(true)
  })

  it('agentRolePrompt 覆盖 role section 但保留工具段', async () => {
    const messages = await getMessages(db, session.id)
    let capturedSystem = ''
    const captureStream = ((_d: unknown, request: { system?: string }) => {
      capturedSystem = request.system ?? ''
      async function* gen(): AsyncGenerator<StreamChunk> {
        yield { _tag: 'text', text: 'planned' }
        yield { _tag: 'done' }
      }
      return gen()
    }) as unknown as () => AsyncGenerator<StreamChunk>
    const deps = makeMockDeps(db, captureStream)
    const state = makeState(session, messages)
    state.config.agentRolePrompt = 'OVERRIDE_PLAN_ROLE'
    state.config.tools = ['read']
    state.tools = listTools(deps.toolRegistry, { config: {}, cwd: deps.cwd }).filter((t) =>
      state.config.tools.includes(t.name),
    )

    for await (const _event of agentLoop(state, deps)) {
    }

    expect(capturedSystem).toContain('OVERRIDE_PLAN_ROLE')
    expect(capturedSystem).toContain('## Available Tools')
    expect(capturedSystem).toContain('**read**')
  })

  it('emits tool_call events and executes the tool', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(events.some((e) => e._tag === 'tool_call_start')).toBe(true)
    expect(events.some((e) => e._tag === 'tool_call_end')).toBe(true)
    expect(events.some((e) => e._tag === 'text_delta')).toBe(true)
    expect(events.some((e) => e._tag === 'done')).toBe(true)

    const start = events.find(
      (e): e is Extract<AgentEvent, { _tag: 'tool_call_start' }> =>
        e._tag === 'tool_call_start' && e.id === 'tc1',
    )
    expect(start?.input).toEqual({ path: 'package.json' })

    const stored = await getMessages(db, session.id)
    const toolMsg = stored.find((m) => m.role === 'tool')
    expect(toolMsg).toBeDefined()
    const resultPart = toolMsg?.content.find((p) => p._tag === 'tool_result')
    expect(resultPart).toBeDefined()
    expect((resultPart as { id: string }).id).toBe('tc1')
  })

  it('系统提示包含共享 promptRegistry 中插件注册的分片', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const promptRegistry = createPromptRegistry()
    registerPromptSection(promptRegistry, {
      id: 'plugin-section',
      content: 'PLUGIN_SECTION_MARKER',
      priority: 15,
    })
    let capturedSystem = ''
    const streamFn = (_ctx: unknown, request: ChatRequest) => {
      capturedSystem = request.system ?? ''
      return mockTextStream('ok')
    }
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('unused')),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
      promptRegistry,
    }
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(capturedSystem).toContain('PLUGIN_SECTION_MARKER')
  })

  it('recall 工具可检索本会话 compaction 归档中的历史结论', async () => {
    const oldMessage = await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: '我们上周决定用 PGLite 单写者模式' }],
    })
    await archiveOriginalEntries(
      db,
      session.id,
      [oldMessage],
      'compaction',
      '上周 PGLite 决策',
      generateId(),
    )
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config.tools = ['recall']
    let turn = 0
    const streamFn = () => {
      const current = turn++
      return (async function* (): AsyncGenerator<StreamChunk> {
        if (current === 0) {
          yield { _tag: 'tool_call_start', id: 'r1', name: 'recall' } as const
          yield {
            _tag: 'tool_call_end',
            id: 'r1',
            argumentsFinal: JSON.stringify({ query: 'PGLite', scope: 'session' }),
          } as const
          yield { _tag: 'done' } as const
          return
        }
        yield { _tag: 'text', text: '答：用 PGLite 单写者模式' } as const
        yield { _tag: 'done' } as const
      })()
    }
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('unused')),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
    }
    state.tools = listTools(deps.toolRegistry, { config: {}, cwd: deps.cwd }).filter((t) =>
      state.config.tools.includes(t.name),
    )
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) events.push(ev)

    const toolEnd = events.find((e) => e._tag === 'tool_call_end')
    expect(toolEnd?._tag).toBe('tool_call_end')
    if (toolEnd?._tag === 'tool_call_end') {
      expect(toolEnd.result._tag).toBe('success')
      if (toolEnd.result._tag === 'success') {
        expect(toolEnd.result.output).toContain('PGLite')
        expect(toolEnd.result.output).toContain('上周 PGLite 决策')
      }
    }
  })

  it('discoverable 工具默认隐藏 schema，load_tools 加载后下一轮可见并持久化', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config.tools = ['read', 'websearch', 'load_tools']
    const requests: ChatRequest[] = []
    let turn = 0
    const streamFn = (_ctx: unknown, request: ChatRequest) => {
      requests.push(request)
      const current = turn++
      return (async function* (): AsyncGenerator<StreamChunk> {
        if (current === 0) {
          yield { _tag: 'tool_call_start', id: 'tc1', name: 'load_tools' } as const
          yield {
            _tag: 'tool_call_end',
            id: 'tc1',
            argumentsFinal: JSON.stringify({ names: ['websearch'] }),
          } as const
          yield { _tag: 'done' } as const
          return
        }
        yield { _tag: 'text', text: 'loaded' } as const
        yield { _tag: 'done' } as const
      })()
    }
    const persistLoadedTools = vi.fn()
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('unused')),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
      persistLoadedTools,
    }
    state.tools = listTools(deps.toolRegistry, { config: {}, cwd: deps.cwd }).filter((t) =>
      state.config.tools.includes(t.name),
    )
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) events.push(ev)

    expect(requests[0]?.tools?.map((t) => t.name).sort()).toEqual(['load_tools', 'read'])
    expect(requests[0]?.system).toContain('## Discoverable Tools')
    expect(requests[0]?.system).toContain('**websearch**')
    expect(requests[1]?.tools?.map((t) => t.name).sort()).toEqual([
      'load_tools',
      'read',
      'websearch',
    ])
    expect(state.loadedTools).toEqual(['websearch'])
    expect(persistLoadedTools).toHaveBeenCalledWith(session.id, ['websearch'])
    expect(events.some((e) => e._tag === 'tool_call_end' && e.result._tag === 'success')).toBe(true)
  })

  it('发往 provider 前对消息与工具输出中的密钥做单向脱敏', async () => {
    const githubToken = `ghp_${'a'.repeat(36)}`
    const apiKey = `sk-${'b'.repeat(24)}`
    await appendMessage(db, session.id, {
      role: 'assistant',
      content: [{ _tag: 'tool_call', id: 'tc-secret', tool: 'read', input: { path: 'x' } }],
    })
    await appendMessage(db, session.id, {
      role: 'tool',
      content: [
        {
          _tag: 'tool_result',
          id: 'tc-secret',
          tool: 'read',
          output: {
            _tag: 'success',
            output: `GITHUB=${githubToken} KEY=${apiKey}`,
          },
        },
      ],
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    let captured: ChatRequest | undefined
    const captureStream = (_ctx: unknown, request: ChatRequest) => {
      captured = request
      return mockTextStream('done')
    }
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('unused')),
      chatStream: captureStream as unknown as () => AsyncGenerator<StreamChunk>,
    }
    for await (const _event of agentLoop(state, deps)) {
    }
    const serialized = JSON.stringify(captured?.messages ?? [])
    expect(serialized).not.toContain(githubToken)
    expect(serialized).not.toContain(apiKey)
    expect(serialized).toContain('[REDACTED:github-token]')
    expect(serialized).toContain('[REDACTED:api-key]')
  })

  it('Plan 模式：写工具在循环中被拒绝；propose_plan 批准后切回普通模式并把计划注入下一轮', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config.tools = ['read', 'write', 'propose_plan']
    const blockedPath = join(tmpdir(), `c0de-plan-blocked-${Date.now()}.txt`)
    let mode: 'normal' | 'plan' = 'plan'
    const approved: Array<{ sessionId: string; plan: string }> = []
    const requests: ChatRequest[] = []
    let turn = 0
    const streamFn = (_ctx: unknown, request: ChatRequest) => {
      requests.push(request)
      const current = turn++
      return (async function* (): AsyncGenerator<StreamChunk> {
        if (current === 0) {
          yield { _tag: 'tool_call_start', id: 'tc1', name: 'write' } as const
          yield {
            _tag: 'tool_call_end',
            id: 'tc1',
            argumentsFinal: JSON.stringify({ path: blockedPath, content: 'x' }),
          } as const
          yield { _tag: 'tool_call_start', id: 'tc2', name: 'propose_plan' } as const
          yield {
            _tag: 'tool_call_end',
            id: 'tc2',
            argumentsFinal: JSON.stringify({ plan: '1. 修改 src/a.ts\n2. 运行测试' }),
          } as const
          yield { _tag: 'done' } as const
          return
        }
        yield { _tag: 'text', text: 'Executing plan.' } as const
        yield { _tag: 'done' } as const
      })()
    }
    const planAwarePermission: LoopDeps['permission'] = {
      check: async (tool, input, ctx) => {
        const base = await autoAllowChecker.check(tool, input, ctx)
        return base._tag === 'ask' ? { _tag: 'allow' } : base
      },
      confirm: () => {},
    }
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('unused')),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
      permission: planAwarePermission,
      sessionMode: () => mode,
      approvePlan: (sessionId, plan) => {
        approved.push({ sessionId, plan })
        mode = 'normal'
      },
    }
    state.tools = listTools(deps.toolRegistry, { config: {}, cwd: deps.cwd }).filter((t) =>
      state.config.tools.includes(t.name),
    )
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) events.push(ev)
    const ends = events.filter(
      (e): e is Extract<AgentEvent, { _tag: 'tool_call_end' }> => e._tag === 'tool_call_end',
    )
    const writeEnd = ends.find((e) => e.id === 'tc1')
    expect(writeEnd?.result._tag).toBe('error')
    if (writeEnd?.result._tag === 'error') {
      expect(writeEnd.result.error).toContain('Plan 模式')
    }
    expect(existsSync(blockedPath)).toBe(false)
    const planEnd = ends.find((e) => e.id === 'tc2')
    expect(planEnd?.result._tag).toBe('success')
    expect(approved).toEqual([{ sessionId: session.id, plan: '1. 修改 src/a.ts\n2. 运行测试' }])
    expect(mode).toBe('normal')
    expect(requests[0]?.system).toContain('# Plan Mode')
    expect(requests[1]?.system).not.toContain('# Plan Mode')
    const secondHasSteering = (requests[1]?.messages ?? []).some((m) => {
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
      return content.includes('Plan mode approved') && content.includes('1. 修改 src/a.ts')
    })
    expect(secondHasSteering).toBe(true)
  })

  it('工具参数解析失败时透明跳过而非中断会话', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockBadJsonToolThenTextStream())
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(events.some((e) => e._tag === 'error')).toBe(false)
    expect(events.some((e) => e._tag === 'tool_call_start' && e.id === 'tc1')).toBe(false)
    expect(events.some((e) => e._tag === 'tool_call_end' && e.id === 'tc1')).toBe(false)
    expect(events.some((e) => e._tag === 'text_delta' && e.text === 'Recovered.')).toBe(true)
    expect(events.some((e) => e._tag === 'done')).toBe(true)

    const stored = await getMessages(db, session.id)
    const leaked = stored
      .flatMap((m) => m.content)
      .filter(
        (p): p is Extract<typeof p, { input: unknown }> =>
          typeof p === 'object' && p !== null && 'input' in p,
      )
      .some(
        (p) =>
          p.input !== null &&
          typeof p.input === 'object' &&
          ('_parseError' in (p.input as object) || '_raw' in (p.input as object)),
      )
    expect(leaked).toBe(false)
    const orphanTool = stored.find(
      (m) => m.role === 'tool' && m.content.some((p) => p._tag === 'tool_result' && p.id === 'tc1'),
    )
    expect(orphanTool).toBeUndefined()
  })

  it('stops on abort', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('Hello'))
    state.abortController.abort()
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(events.some((e) => e._tag === 'error')).toBe(true)
  })

  it('respects maxTurns', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config.maxTurns = 1
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(events.some((e) => e._tag === 'error' && e.error._tag === 'max_turns')).toBe(true)
  })

  it('被 max_tokens 截断时报错而非静默当作完成', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockLengthTruncatedStream())
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(events.some((e) => e._tag === 'done')).toBe(false)
    expect(events.some((e) => e._tag === 'error')).toBe(true)
    expect(state.status._tag).toBe('stopped')
    if (state.status._tag === 'stopped') {
      expect(state.status.reason).toBe('error')
    }
  })

  it('顾问在工具轮收 willContinue=true、无工具终答收 willContinue=false', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const calls: { willContinue: boolean; messageCount: number }[] = []
    const deps = {
      ...makeMockDeps(db, () => mockToolThenTextStream()),
      advisorRuntime: {
        onTurnEnd: (input: { willContinue: boolean; messages: Message[] }) => {
          calls.push({ willContinue: input.willContinue, messageCount: input.messages.length })
        },
      },
    }
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(calls.map((c) => c.willContinue)).toEqual([true, false])
    expect(calls.every((c) => c.messageCount > 0)).toBe(true)
  })

  it('chillax 关键词透传 reasoningEffort=low 与解析后的 reasoningParam', async () => {
    const chillaxSession = await createSession(db, 'test')
    await appendMessage(db, chillaxSession.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'please chillax this' }],
    })
    const messages = await getMessages(db, chillaxSession.id)
    const state = makeState(chillaxSession, messages)
    let captured: ChatRequest | undefined
    const streamFn = (_ctx: unknown, request: ChatRequest) => {
      captured = request
      return mockTextStream('ok')
    }
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('ignored')),
      config: testConfig({
        providers: [
          {
            name: 'mock',
            protocol: 'openai' as const,
            apiKey: 'k',
            reasoningParam: 'reasoning_effort',
          },
        ],
      }),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
    }
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(captured?.reasoningEffort).toBe('low')
    expect(captured?.reasoningParam).toBe('reasoning_effort')

    let explicit: ChatRequest | undefined
    const state2 = makeState(chillaxSession, messages)
    state2.config.reasoningEffort = 'high'
    const deps2 = {
      ...deps,
      chatStream: ((_ctx: unknown, request: ChatRequest) => {
        explicit = request
        return mockTextStream('ok')
      }) as unknown as LoopDeps['chatStream'],
    }
    for await (const _ev of agentLoop(state2, deps2)) {
    }
    expect(explicit?.reasoningEffort).toBe('high')
  })

  it('wires compaction.reserveTokens into createAgent and loop token budgets', async () => {
    const compactConfig = {
      enabled: false,
      threshold: 0.8,
      reserveTokens: 1234,
      keepRecentTokens: 4000,
    }
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('ok')),
      config: testConfig({ compaction: compactConfig }),
    }
    const messages = await getMessages(db, session.id)
    const created = await createAgent(
      session,
      { provider: 'mock', model: 'mock', tools: ['read'], plugins: [], maxTurns: 10 },
      deps,
    )
    expect(created.tokenBudget.reserved).toBe(1234)

    const state = makeState(session, messages)
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(state.tokenBudget.total).not.toBe(100_000)
    expect(state.tokenBudget.reserved).toBe(1234)
  })

  it('drains steering messages before LLM call', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.steeringQueue.push('Be extra careful')
    const deps = makeMockDeps(db, () => mockTextStream('ok'))
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(state.steeringQueue).toEqual([])
  })

  it('steering 消息插入最后一条 user 消息之前（非末尾）', async () => {
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: '请workflowz帮我重构' }],
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.steeringQueue.push('<workflow-notice>use task tool</workflow-notice>')

    let capturedMessages: Array<{ role: string }> = []
    const captureDeps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('ok')),
      chatStream: ((_ctx: unknown, request: { messages: Array<{ role: string }> }) => {
        capturedMessages = request.messages
        return mockTextStream('ok')
      }) as unknown as LoopDeps['chatStream'],
    }
    for await (const _ev of agentLoop(state, captureDeps)) {
    }

    const steeringMsgs = capturedMessages
      .map((m, i) => ({ role: m.role, idx: i }))
      .filter((m) => m.role === 'system' && m.idx > 0)
    const lastUserIdx = (() => {
      for (let i = capturedMessages.length - 1; i >= 0; i--) {
        if (capturedMessages[i]?.role === 'user') return i
      }
      return -1
    })()
    expect(steeringMsgs.length).toBeGreaterThan(0)
    const steeringPos = steeringMsgs[0]?.idx ?? -1
    expect(steeringPos).toBeGreaterThanOrEqual(0)
    expect(steeringPos).toBeLessThan(lastUserIdx)
  })

  it('同前缀多轮调用归入同一 segment，calls 增量追加', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(state.segments).toHaveLength(1)
    const seg = state.segments[0]
    if (!seg) throw new Error('missing segment')
    expect(seg.trigger).toBe('initial')
    expect(seg.calls).toHaveLength(2)
    expect(seg.systemPrompt).toBeTruthy()
    expect(seg.tools).toEqual([])
    const c0 = seg.calls[0]
    if (!c0) throw new Error('missing call 0')
    expect(c0.responseText).toBe('')
    expect(c0.latency.total).toBeGreaterThanOrEqual(0)
    const c1 = seg.calls[1]
    if (!c1) throw new Error('missing call 1')
    expect(c1.responseText.length).toBeGreaterThan(0)
  })

  it('call 记录 usage 与 thinking（当 stream 提供）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    async function* streamWithUsage(): AsyncGenerator<StreamChunk> {
      yield { _tag: 'thinking', text: 'let me think' } as const
      yield { _tag: 'text', text: 'answer' } as const
      yield { _tag: 'usage', inputTokens: 10, outputTokens: 5, cacheRead: 2 } as const
      yield { _tag: 'done' } as const
    }
    const deps = makeMockDeps(db, () => streamWithUsage())
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(state.segments).toHaveLength(1)
    const seg = state.segments[0]
    const call = seg?.calls[0]
    if (!call) throw new Error('missing call')
    expect(call.usage).toEqual({ input: 10, output: 5, cacheRead: 2 })
    expect(call.thinking).toBe('let me think')
    expect(call.responseText).toBe('answer')
  })

  it('回退目标服务的调用：usage_events 与成本归属实际路由', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const registry = buildRegistryFromConfig({
      ...DEFAULT_CONFIG,
      providers: [
        {
          name: 'mock',
          protocol: 'openai',
          apiKey: 'k',
          baseURL: 'https://mock',
          models: { mock: { costPer1kInput: 10, costPer1kOutput: 10 } },
        },
        {
          name: 'backup',
          protocol: 'openai',
          apiKey: 'k',
          baseURL: 'https://backup',
          models: { small: { costPer1kInput: 1, costPer1kOutput: 2 } },
        },
      ],
    })
    async function* servedByFallback(): AsyncGenerator<StreamChunk> {
      yield { _tag: 'text', text: 'answer' } as const
      yield {
        _tag: 'usage',
        inputTokens: 1000,
        outputTokens: 500,
        provider: 'backup',
        model: 'small',
      } as const
      yield { _tag: 'done' } as const
    }
    const deps: LoopDeps = { ...makeMockDeps(db, () => servedByFallback()), llmRegistry: registry }
    for await (const _ev of agentLoop(state, deps)) {
    }
    const rows = await db.db.select().from(usageEvents).where(eq(usageEvents.sessionId, session.id))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ provider: 'backup', model: 'small' })
    expect(rows[0]?.cost).toBeCloseTo(2, 6)
    expect(state.segments[0]).toMatchObject({ provider: 'mock', model: 'mock' })
  })

  it('中途 model 变化 → 开新段 trigger=model_change', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('hi'))
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(state.segments).toHaveLength(1)
    state.config.model = 'other-model'
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(state.segments).toHaveLength(2)
    const seg2 = state.segments[1]
    if (!seg2) throw new Error('missing segment 2')
    expect(seg2.trigger).toBe('model_change')
    expect(seg2.model).toBe('other-model')
  })

  it('P3：budgetPause 超支暂停 run，恢复后不再因预算重复暂停', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 1000, outputTokens: 0, cost: 11 })

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('still running')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 10, budgetAction: 'pause' },
      },
      budgetPause: true,
    }

    const events: AgentEvent[] = []
    const gen = agentLoop(state, deps)
    let pausedSeen = false
    let pull = await gen.next()
    let guard = 0
    while (!pull.done && guard < 30) {
      const value = pull.value
      if (value) {
        events.push(value)
        if (value._tag === 'status_change' && value.status._tag === 'paused') {
          pausedSeen = true
          expect(value.status.pauseReason).toContain('预算')
          break
        }
      }
      pull = await gen.next()
      guard += 1
    }
    expect(pausedSeen).toBe(true)
    expect(state.budgetPauseTriggered).toBe(true)

    state.status = { _tag: 'running', turnCount: 0 }
    let sawDone = false
    while (!pull.done && guard < 60) {
      pull = await gen.next()
      guard += 1
      const value = pull.value
      if (value) {
        events.push(value)
        if (value._tag === 'done') {
          sawDone = true
          break
        }
      }
    }
    expect(sawDone).toBe(true)
    expect(events.some((e) => e._tag === 'text_delta' && e.text === 'still running')).toBe(true)
    expect(
      events.filter((e) => e._tag === 'status_change' && e.status._tag === 'paused'),
    ).toHaveLength(1)
  })

  it('P2-3：预算暂停原因落盘；重建 run 消费标记后不再暂停（热更新/重启场景）', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 1000, outputTokens: 0, cost: 11 })

    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('after restart')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 10, budgetAction: 'pause' },
      },
      budgetPause: true,
    }

    const state = makeState(session, await getMessages(db, session.id))
    const gen = agentLoop(state, deps)
    let pull = await gen.next()
    let guard = 0
    while (!pull.done && guard < 30) {
      const value = pull.value
      if (value?._tag === 'status_change' && value.status._tag === 'paused') break
      pull = await gen.next()
      guard += 1
    }
    expect(state.budgetPauseTriggered).toBe(true)

    state.abortController.abort()
    state.status = { _tag: 'stopped', reason: 'aborted' }
    guard = 0
    while (!pull.done && guard < 30) {
      pull = await gen.next()
      guard += 1
    }
    expect(pull.done).toBe(true)
    const row = await db.db.query.sessions.findFirst({ where: eq(sessions.id, session.id) })
    const meta = (row?.metadata ?? {}) as SessionMetadata
    expect(typeof meta.budgetPauseReason).toBe('string')

    const state2 = makeState(session, await getMessages(db, session.id))
    expect(state2.budgetPauseTriggered).toBeFalsy()
    const prior = await consumeBudgetPauseMarker(db, session.id)
    expect(typeof prior).toBe('string')
    if (prior) state2.budgetPauseTriggered = true

    const gen2 = agentLoop(state2, deps)
    let pausedAgain = false
    let sawDone = false
    pull = await gen2.next()
    guard = 0
    while (!pull.done && guard < 30) {
      const value = pull.value
      if (value) {
        if (value._tag === 'status_change' && value.status._tag === 'paused') {
          pausedAgain = true
          break
        }
        if (value._tag === 'done') {
          sawDone = true
          break
        }
      }
      pull = await gen2.next()
      guard += 1
    }
    expect(pausedAgain).toBe(false)
    expect(sawDone).toBe(true)
    expect(await consumeBudgetPauseMarker(db, session.id)).toBeNull()
  })

  it('P2-2：金额轴超支暂停时，价格未知调用并入暂停文案（口径低估不静默）', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 1000, outputTokens: 0, cost: 11 })
    await recordUsage({ projectId: 'proj-1', inputTokens: 100, outputTokens: 0, cost: null })

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('x')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 10, budgetAction: 'pause' },
      },
      budgetPause: true,
    }

    const gen = agentLoop(state, deps)
    let pausedReason = ''
    let guard = 0
    for (let pull = await gen.next(); !pull.done && guard < 30; pull = await gen.next()) {
      guard += 1
      const value = pull.value
      if (value?._tag === 'status_change' && value.status._tag === 'paused') {
        pausedReason = value.status.pauseReason ?? ''
        break
      }
    }
    expect(pausedReason).toContain('预算')
    expect(pausedReason).toContain('金额口径低估')
  })

  it('P2-2：金额轴未超支但价格未知调用无 token 兜底 → 每 run 记一次告警日志，不阻断', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await seedProjectSession()
      await recordUsage({ projectId: 'proj-1', inputTokens: 100, outputTokens: 0, cost: null })

      const messages = await getMessages(db, session.id)
      const state = makeState(session, messages)
      const deps: LoopDeps = {
        ...makeMockDeps(db, () => mockTextStream('still running')),
        config: {
          ...DEFAULT_CONFIG,
          usage: { monthlyBudgetUsd: 10, budgetAction: 'pause' },
        },
        budgetPause: true,
      }

      const events: AgentEvent[] = []
      for await (const ev of agentLoop(state, deps)) events.push(ev)
      expect(events.some((e) => e._tag === 'done')).toBe(true)
      expect(events.some((e) => e._tag === 'status_change' && e.status._tag === 'paused')).toBe(
        false,
      )
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('金额口径低估'))
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('P3：budgetPause=false（CLI 等无恢复 UI）不暂停', async () => {
    await recordUsage({ projectId: null, inputTokens: 1000, outputTokens: 0, cost: 11 })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('no pause')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 10, budgetAction: 'pause' },
      },
    }
    const statuses: AgentStatus[] = []
    for await (const ev of agentLoop(state, deps)) {
      if (ev._tag === 'status_change') statuses.push(ev.status)
    }
    expect(statuses.some((s) => s._tag === 'paused')).toBe(false)
  })

  it('P0-3：budgetAbort 超支中止 run（硬封顶，产出 error 而非暂停挂起）', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 1000, outputTokens: 0, cost: 11 })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('should not run')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 10, budgetAction: 'abort' },
      },
      budgetAbort: true,
    }
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) events.push(ev)

    const errEv = events.find((e) => e._tag === 'error')
    expect(errEv).toBeDefined()
    const err = errEv?._tag === 'error' ? errEv.error : undefined
    expect(err?._tag).toBe('unexpected')
    if (err?._tag === 'unexpected') {
      expect(err.message).toContain('预算')
    }
    expect(events.some((e) => e._tag === 'text_delta')).toBe(false)
    expect(events.some((e) => e._tag === 'status_change' && e.status._tag === 'paused')).toBe(false)
    expect(state.status._tag).toBe('stopped')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('P1-3：全局预算超支暂停（项目预算 0，其他项目的花费触发全局护栏）', async () => {
    await recordUsage({
      projectId: 'another-project',
      inputTokens: 1000,
      outputTokens: 0,
      cost: 11,
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('budget hit')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 0, globalMonthlyBudgetUsd: 10, budgetAction: 'pause' },
      },
      budgetPause: true,
    }
    const gen = agentLoop(state, deps)
    let pausedReason = ''
    let guard = 0
    let pull = await gen.next()
    while (!pull.done && guard < 30) {
      const value = pull.value
      if (value && value._tag === 'status_change' && value.status._tag === 'paused') {
        pausedReason = value.status.pauseReason ?? ''
        break
      }
      pull = await gen.next()
      guard += 1
    }
    expect(pausedReason).toContain('全局预算')
    expect(pausedReason).toContain('10')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('P0：token 预算超支暂停（价格未知 cost=null，金额护栏失效，token 兜底）', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 400, outputTokens: 200, cost: null })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('token over')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 0, monthlyTokenBudget: 500, budgetAction: 'pause' },
      },
      budgetPause: true,
    }
    const gen = agentLoop(state, deps)
    let pausedReason = ''
    let guard = 0
    let pull = await gen.next()
    while (!pull.done && guard < 30) {
      const value = pull.value
      if (value && value._tag === 'status_change' && value.status._tag === 'paused') {
        pausedReason = value.status.pauseReason ?? ''
        break
      }
      pull = await gen.next()
      guard += 1
    }
    expect(pausedReason).toContain('token 预算')
    expect(pausedReason).toContain('600')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('P：tokenBudgetAction=warn 时 token 超支不暂停（金额与 token 动作解耦）', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 400, outputTokens: 200, cost: null })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('token over')),
      config: {
        ...DEFAULT_CONFIG,
        usage: {
          monthlyBudgetUsd: 0,
          monthlyTokenBudget: 500,
          budgetAction: 'pause',
          tokenBudgetAction: 'warn',
        },
      },
      budgetPause: true,
    }
    const gen = agentLoop(state, deps)
    let paused = false
    let guard = 0
    let pull = await gen.next()
    while (!pull.done && guard < 30) {
      const value = pull.value
      if (value && value._tag === 'status_change' && value.status._tag === 'paused') {
        paused = true
        break
      }
      pull = await gen.next()
      guard += 1
    }
    expect(paused).toBe(false)
    expect(state.budgetPauseTriggered).toBeFalsy()
  })

  it('P1：金额=pause、token=abort 时 token 超支独立中止（不再被 pause 分支降级）', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 400, outputTokens: 200, cost: 5 })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('should not run')),
      config: {
        ...DEFAULT_CONFIG,
        usage: {
          monthlyBudgetUsd: 10,
          monthlyTokenBudget: 500,
          budgetAction: 'pause',
          tokenBudgetAction: 'abort',
        },
      },
      budgetPause: true,
    }
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) events.push(ev)

    expect(events.some((e) => e._tag === 'error')).toBe(true)
    expect(events.some((e) => e._tag === 'status_change' && e.status._tag === 'paused')).toBe(false)
    expect(state.status._tag).toBe('stopped')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('P1：金额=abort、token=pause 时金额超支独立中止（不再被 token pause 分支降级）', async () => {
    await seedProjectSession()
    await recordUsage({ projectId: 'proj-1', inputTokens: 100, outputTokens: 0, cost: 11 })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('should not run')),
      config: {
        ...DEFAULT_CONFIG,
        usage: {
          monthlyBudgetUsd: 10,
          monthlyTokenBudget: 500,
          budgetAction: 'abort',
          tokenBudgetAction: 'pause',
        },
      },
      budgetPause: true,
    }
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) events.push(ev)

    expect(events.some((e) => e._tag === 'error')).toBe(true)
    expect(events.some((e) => e._tag === 'status_change' && e.status._tag === 'paused')).toBe(false)
    expect(state.status._tag).toBe('stopped')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('压缩失败时记录警告但不中断循环（非致命）', async () => {
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'earlier context one' }],
    })
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'earlier context two' }],
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, threshold: 0, keepRecentTokens: 1 },
    }

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }

      expect(warnSpy).toHaveBeenCalled()
      const failCall = warnSpy.mock.calls.find((c) => String(c[0]).includes('[compaction] failed'))
      expect(failCall).toBeDefined()
      expect(events.some((e) => e._tag === 'done')).toBe(true)
      expect(events.some((e) => e._tag === 'error')).toBe(false)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('context-overflow 触发压缩后重试成功（第二次流返回正常文本）', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockOverflowThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, keepRecentTokens: 0 },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }

      const compactionSeg = state.segments.find((s) => s.trigger === 'compaction')
      expect(compactionSeg).toBeDefined()
      expect(events.some((e) => e._tag === 'done')).toBe(true)
      expect(
        events.some((e) => e._tag === 'text_delta' && e.text === 'Recovered after compaction.'),
      ).toBe(true)
      expect(events.some((e) => e._tag === 'error')).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('工具调用死循环守卫：连续 5 轮同错注入 steering，再 2 轮终止', async () => {
    let turn = 0
    const requests: ChatRequest[] = []
    const streamFn = (_ctx: unknown, request: ChatRequest) => {
      requests.push(request)
      turn += 1
      const current = turn
      return (async function* (): AsyncGenerator<StreamChunk> {
        yield { _tag: 'tool_call_start', id: `tc${current}`, name: 'read' } as const
        yield {
          _tag: 'tool_call_end',
          id: `tc${current}`,
          argumentsFinal: JSON.stringify({ path: 'missing.txt' }),
        } as const
        yield { _tag: 'done' } as const
      })()
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config.maxTurns = 12
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('ignored')),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
    }
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(turn).toBe(7)
    const guardError = events.find(
      (e) =>
        e._tag === 'error' && e.error._tag === 'unexpected' && /Loop guard/i.test(e.error.message),
    )
    expect(guardError).toBeDefined()
    expect(state.status._tag).toBe('stopped')
    const steered = requests.some((req) =>
      req.messages.some(
        (m) => typeof m.content === 'string' && m.content.includes('failed 5 times in a row'),
      ),
    )
    expect(steered).toBe(true)
  })

  it('overflow 先本地 shake 旧 tool 输出并重试；再次 overflow 再压缩', async () => {
    let call = 0
    async function* shakeOverflowStream(): AsyncGenerator<StreamChunk> {
      call += 1
      if (call === 1) {
        yield {
          _tag: 'error',
          error: { message: 'prompt is too long', classification: 'context-overflow' },
        }
        return
      }
      if (call === 2) {
        yield {
          _tag: 'error',
          error: { message: 'prompt is still too long', classification: 'context-overflow' },
        }
        return
      }
      yield { _tag: 'text', text: 'Recovered after shake and compaction.' }
      yield { _tag: 'done' }
    }
    await appendMessage(db, session.id, {
      role: 'assistant',
      content: [{ _tag: 'tool_call', id: 'r1', tool: 'read', input: { path: 'big.ts' } }],
    })
    await appendMessage(db, session.id, {
      role: 'tool',
      content: [
        {
          _tag: 'tool_result',
          id: 'r1',
          tool: 'read',
          output: { _tag: 'success', output: 'X'.repeat(20_000) },
        },
      ],
    })
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Y'.repeat(70_000) }],
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const requests: ChatRequest[] = []
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('ignored')),
      config: testConfig({
        compaction: { enabled: false, threshold: 0.8, reserveTokens: 8000, keepRecentTokens: 0 },
      }),
      chatStream: ((_ctx: unknown, request: ChatRequest) => {
        requests.push(request)
        return shakeOverflowStream()
      }) as unknown as LoopDeps['chatStream'],
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }
      expect(events.some((e) => e._tag === 'done')).toBe(true)
      expect(
        events.some(
          (e) => e._tag === 'text_delta' && e.text === 'Recovered after shake and compaction.',
        ),
      ).toBe(true)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(requests.length).toBe(3)
      const toolContent = (req: ChatRequest | undefined): string => {
        const msg = req?.messages.find((m) => m.role === 'tool')
        return typeof msg?.content === 'string' ? msg.content : ''
      }
      expect(toolContent(requests[0])).toContain('X'.repeat(1000))
      expect(toolContent(requests[1])).not.toContain('X'.repeat(1000))
    } finally {
      spy.mockRestore()
    }
  })

  it('已压缩过一次后再次 overflow 不再重试（直接 yield error）', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockOverflowOnlyStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, keepRecentTokens: 0 },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }

      const errors = events.filter((e) => e._tag === 'error')
      expect(errors).toHaveLength(1)
      expect(events.some((e) => e._tag === 'done')).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('压缩后仍超阈值时设置 compactionDeadEnd 并发出非致命警告', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, threshold: 0, keepRecentTokens: 1 },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }

      expect(state.compactionDeadEnd).toBe(true)
      const warning = events.find(
        (e) =>
          e._tag === 'error' &&
          e.error._tag === 'unexpected' &&
          e.error.message.includes('freed too little context'),
      )
      expect(warning).toBeDefined()
      expect(events.some((e) => e._tag === 'done')).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('compactionDeadEnd 后同一轮对话不再重复触发自动压缩', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTwoToolThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, threshold: 0, keepRecentTokens: 1 },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    try {
      for await (const _ev of agentLoop(state, deps)) {
      }

      expect(state.compactionDeadEnd).toBe(true)
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('新一轮 agentLoop（新用户消息）重置 compactionDeadEnd', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, threshold: 0, keepRecentTokens: 1 },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    try {
      for await (const _ev of agentLoop(state, deps)) {
      }
      expect(state.compactionDeadEnd).toBe(true)

      deps.config = {
        ...DEFAULT_CONFIG,
        compaction: { ...DEFAULT_CONFIG.compaction, enabled: false },
      }
      for await (const _ev of agentLoop(state, deps)) {
      }
      expect(state.compactionDeadEnd).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('midTurnEnabled=false（默认）时工具后不触发中轮压缩', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: {
        ...DEFAULT_CONFIG.compaction,
        enabled: false,
        midTurnEnabled: false,
        threshold: 0,
        keepRecentTokens: 0,
      },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    try {
      for await (const _ev of agentLoop(state, deps)) {
      }
      expect(spy).not.toHaveBeenCalled()
      expect(state.segments.find((s) => s.trigger === 'compaction')).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })

  it('midTurnEnabled=true 且超阈值时工具后触发中轮压缩', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: {
        ...DEFAULT_CONFIG.compaction,
        enabled: false,
        midTurnEnabled: true,
        threshold: 0,
        keepRecentTokens: 0,
      },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }
      expect(spy).toHaveBeenCalled()
      const compactionSeg = state.segments.find((s) => s.trigger === 'compaction')
      expect(compactionSeg).toBeDefined()
      expect(events.some((e) => e._tag === 'compaction_done')).toBe(true)
      expect(events.some((e) => e._tag === 'error')).toBe(false)
      expect(events.some((e) => e._tag === 'done')).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('暂停中的 run 被 abort（signal-only 路径）', () => {
  it('仅 abort signal（不改 status）→ 暂停等待退出，loop 收敛', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('unused'))
    const gen = agentLoop(state, deps)
    state.status = { _tag: 'paused', pauseReason: 'test pause' }
    const first = await gen.next()
    expect(first.value?._tag).toBe('status_change')

    state.abortController.abort()

    let pull = first
    const outcome = await Promise.race([
      (async () => {
        let guard = 0
        while (!pull.done && guard < 50) {
          pull = await gen.next()
          guard += 1
        }
        return pull.done ? 'done' : 'not-done'
      })(),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 3000)),
    ])
    if (outcome !== 'done') {
      state.status = { _tag: 'stopped', reason: 'aborted' }
      await gen.next().catch(() => {})
    }
    expect(outcome).toBe('done')
  })

  it('父 run abort 级联到暂停中的子 run：子状态置 stopped 且 run 收敛', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)

    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let turn = 0
    const deps = {
      ...makeMockDeps(db, () => {
        const n = turn++
        async function* gen(): AsyncGenerator<StreamChunk> {
          if (n === 0) {
            await gate
            yield { _tag: 'tool_call_start', id: 'tc1', name: 'read' } as const
            yield {
              _tag: 'tool_call_end',
              id: 'tc1',
              argumentsFinal: JSON.stringify({ path: 'package.json', limit: 1 }),
            } as const
            yield { _tag: 'done' } as const
            return
          }
          yield { _tag: 'text', text: 'child done' } as const
          yield { _tag: 'done' } as const
        }
        return gen()
      }),
      registerChildRun: (run: { state: AgentState }) => {
        childState = run.state
        return () => {}
      },
    }
    let childState: AgentState | undefined

    const run = runSubAgent(deps, state, { agentType: 'general', prompt: 'p' })
    await vi.waitFor(() => expect(childState?.status._tag).toBe('running'))

    pauseAgent(childState as AgentState, 'permission timeout')
    release()

    const childSessionId = (childState as AgentState).session.id
    await vi.waitFor(
      async () => {
        const row = await db.db.query.sessions.findFirst({ where: eq(sessions.id, childSessionId) })
        expect((row?.metadata as SessionMetadata | null)?.lastRun?.status).toBe('paused')
      },
      { timeout: 10_000 },
    )

    state.abortController.abort()

    const outcome = await Promise.race([
      run.then(() => 'settled'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 3000)),
    ])
    if (outcome !== 'settled') {
      if (childState) childState.status = { _tag: 'stopped', reason: 'aborted' }
      await run.catch(() => {})
    }
    expect(outcome).toBe('settled')
    expect(childState?.status._tag).toBe('stopped')
  })
})

describe('contextWindow 兜底与 token 预算同步', () => {
  it('provider 未声明 contextWindow 时回填保守估计、同步预算并告警（仅一次）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('hi'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for await (const _ev of agentLoop(state, deps)) {
      }
      expect(state.tokenBudget.total).toBe(32_000)
      const warnCalls = warnSpy.mock.calls.filter((c) =>
        String(c[0]).includes('未声明 contextWindow'),
      )
      expect(warnCalls).toHaveLength(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('保守估计以真实 input token 为下限（inputTokens × 2 > 兜底值）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const streamWithUsage = async function* (): AsyncGenerator<StreamChunk> {
      yield { _tag: 'text', text: 'hi' } as const
      yield { _tag: 'usage', inputTokens: 20_000, outputTokens: 100 } as const
      yield { _tag: 'done' } as const
    }
    const deps = makeMockDeps(db, streamWithUsage)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for await (const _ev of agentLoop(state, deps)) {
      }
      expect(state.tokenBudget.total).toBe(40_000)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('provider 已声明 contextWindow 时按真实值同步预算、不告警', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const registry = createRegistry()
    registerProvider(registry, {
      name: 'mock',
      baseURL: 'http://localhost',
      apiKey: 'key',
      models: {
        mock: {
          contextWindow: 200_000,
          maxOutput: 4096,
          supportsTools: true,
          supportsVision: false,
          supportsThinking: false,
          costPer1kInput: 0,
          costPer1kOutput: 0,
        },
      },
    })
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('hi')),
      llmRegistry: registry,
    }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for await (const _ev of agentLoop(state, deps)) {
      }
      expect(state.tokenBudget.total).toBe(200_000)
      const warnCalls = warnSpy.mock.calls.filter((c) =>
        String(c[0]).includes('未声明 contextWindow'),
      )
      expect(warnCalls).toHaveLength(0)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('processes <todo:*> tags from assistant text and updates state', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () =>
      mockTextStream(
        'Let me set up tasks.\n<todo:init><todo:phase name="Work"><todo:item>Task A</todo:item><todo:item>Task B</todo:item></todo:phase></todo:init>',
      ),
    )

    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }

    expect(state.todoPhases).toHaveLength(1)
    expect(state.todoPhases[0]?.name).toBe('Work')
    expect(state.todoPhases[0]?.tasks).toHaveLength(2)

    const todoUpdate = events.find((e) => e._tag === 'todo_update')
    expect(todoUpdate).toBeTruthy()
    if (todoUpdate && todoUpdate._tag === 'todo_update') {
      expect(todoUpdate.phases).toHaveLength(1)
      expect(todoUpdate.phases[0]?.tasks).toHaveLength(2)
    }
  })

  it('injects steering on tag error', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.todoPhases = [{ name: 'Setup', tasks: [{ content: 'Task A', status: 'pending' }] }]
    const deps = makeMockDeps(db, () => mockTextStream('<todo:done seq="9-9" />'))

    for await (const _ev of agentLoop(state, deps)) {
    }

    expect(state.steeringQueue.length).toBeGreaterThan(0)
    expect(state.steeringQueue[0]).toContain('Invalid seq')
  })
})

describe('agentLoop with hookRunner', () => {
  it('fires provider:before hook before LLM call', async () => {
    const hookRunner = createHookRunner()
    const beforeHandler = vi.fn((data) => data)
    hookRunner.on('provider:before', beforeHandler)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDepsWithHooks(db, () => mockTextStream('hello'), hookRunner)
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(beforeHandler).toHaveBeenCalledOnce()
    const callArg = beforeHandler.mock.calls[0]?.[0] as { request: { model: string } }
    expect(callArg.request.model).toBe('mock')
  })

  it('passes promptCacheKey=sessionId only when the provider config opts in', async () => {
    const messages = await getMessages(db, session.id)
    const capturedKeys: (string | undefined)[] = []
    const streamFn = (_ctx: unknown, request: { promptCacheKey?: string }) => {
      capturedKeys.push(request.promptCacheKey)
      return mockTextStream('ok')
    }
    const baseDeps = makeMockDeps(db, () => mockTextStream('ignored'))
    const plain = { ...baseDeps, chatStream: streamFn as unknown as LoopDeps['chatStream'] }
    for await (const _ev of agentLoop(makeState(session, messages), plain)) {
    }
    const optedIn = {
      ...baseDeps,
      config: testConfig({
        providers: [
          { name: 'mock', protocol: 'openai' as const, apiKey: 'k', promptCacheKey: true },
        ],
      }),
      chatStream: streamFn as unknown as LoopDeps['chatStream'],
    }
    for await (const _ev of agentLoop(makeState(session, messages), optedIn)) {
    }
    expect(capturedKeys).toEqual([undefined, session.id])
  })

  it('aborts when provider:before returns false', async () => {
    const hookRunner = createHookRunner()
    hookRunner.on('provider:before', () => false)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDepsWithHooks(db, () => mockTextStream('should-not-appear'), hookRunner)
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(events.some((e) => e._tag === 'error')).toBe(true)
    expect(events.some((e) => e._tag === 'text_delta')).toBe(false)
  })

  it('fires message:before hook with messages array', async () => {
    const hookRunner = createHookRunner()
    const beforeHandler = vi.fn((data) => data)
    hookRunner.on('message:before', beforeHandler)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDepsWithHooks(db, () => mockTextStream('ok'), hookRunner)
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(beforeHandler).toHaveBeenCalledOnce()
    const callArg = beforeHandler.mock.calls[0]?.[0] as { messages: unknown[] }
    expect(Array.isArray(callArg.messages)).toBe(true)
    expect(callArg.messages.length).toBeGreaterThan(0)
  })

  it('fires provider:after hook after stream completes', async () => {
    const hookRunner = createHookRunner()
    const afterHandler = vi.fn()
    hookRunner.on('provider:after', afterHandler)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDepsWithHooks(db, () => mockTextStream('response'), hookRunner)
    for await (const _ev of agentLoop(state, deps)) {
    }
    expect(afterHandler).toHaveBeenCalledOnce()
    const callArg = afterHandler.mock.calls[0]?.[0] as { chunks: StreamChunk[] }
    expect(callArg.chunks.length).toBeGreaterThan(0)
    expect(callArg.chunks.some((c: StreamChunk) => c._tag === 'text')).toBe(true)
  })

  it('passes hookRunner to executeToolCalls (tool:before fires)', async () => {
    const hookRunner = createHookRunner()
    const toolBeforeHandler = vi.fn((data) => data)
    hookRunner.on('tool:before', toolBeforeHandler)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDepsWithHooks(db, () => mockToolThenTextStream(), hookRunner)
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    expect(toolBeforeHandler).toHaveBeenCalledOnce()
    const callArg = toolBeforeHandler.mock.calls[0]?.[0] as { tool: string }
    expect(callArg.tool).toBe('read')
  })
})

describe('agentLoop task delegation (spec §12.3)', () => {
  function mockTaskDelegationStream(): () => AsyncGenerator<StreamChunk> {
    let call = 0
    return () => {
      const n = call++
      async function* gen() {
        if (n === 0) {
          yield { _tag: 'tool_call_start', id: 'tc1', name: 'task' } as const
          yield {
            _tag: 'tool_call_end',
            id: 'tc1',
            argumentsFinal: JSON.stringify({
              prompt: 'write unit tests for the parser',
              description: 'Test writer',
            }),
          } as const
          yield { _tag: 'done' } as const
        } else if (n === 1) {
          yield { _tag: 'text', text: 'tests written' } as const
          yield { _tag: 'done' } as const
        } else {
          yield { _tag: 'text', text: 'Delegated.' } as const
          yield { _tag: 'done' } as const
        }
      }
      return gen()
    }
  }

  it('runs a sub-agent via the task tool and returns its output', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config = { ...state.config, tools: ['task'] }
    const deps = makeMockDeps(db, mockTaskDelegationStream())
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }

    const start = events.find((e) => e._tag === 'tool_call_start' && e.tool === 'task')
    expect(start).toBeTruthy()

    const end = events.find((e) => e._tag === 'tool_call_end')
    expect(end).toBeTruthy()
    if (end && end._tag === 'tool_call_end') {
      expect(end.result._tag).toBe('success')
      if (end.result._tag === 'success') {
        expect(end.result.output).toContain('tests written')
        expect(end.result.metadata?.sessionId).toBeTruthy()
      }
    }

    expect(events.some((e) => e._tag === 'done')).toBe(true)
  })

  it('creates an isolated child session in the DB', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config = { ...state.config, tools: ['task'] }
    const deps = makeMockDeps(db, mockTaskDelegationStream())
    for await (const _ev of agentLoop(state, deps)) {
    }
    const { listSessions } = await import('../session/index.js')
    const all = await listSessions(db)
    const child = all.find((s) => s.title === 'Test writer')
    expect(child).toBeTruthy()
    expect(child?.id).not.toBe(session.id)
  })

  it('子 agent 会话继承父会话 source（CLI 父会话派生子随父同树可见）', async () => {
    session = { ...session, source: 'cli' }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config = { ...state.config, tools: ['task'] }
    const deps = makeMockDeps(db, mockTaskDelegationStream())
    for await (const _ev of agentLoop(state, deps)) {
    }
    const { listAllSessions } = await import('../session/session.js')
    const { listSessions } = await import('../session/index.js')
    const child = (await listAllSessions(db)).find((s) => s.title === 'Test writer')
    expect(child).toBeTruthy()
    expect(child?.source).toBe('cli')
    const webVisible = (await listSessions(db)).some((s) => s.title === 'Test writer')
    expect(webVisible).toBe(true)
  })
})

describe('runSubAgent background', () => {
  it('background 模式立即返回 running，不阻塞', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('child output'))
    const result = await runSubAgent(deps, state, {
      agentType: 'general',
      prompt: 'p',
      background: true,
    })
    expect(result._tag).toBe('running')
    if (result._tag === 'running') {
      expect(result.sessionId).toBeTruthy()
      expect(result.jobId).toBe(result.sessionId)
    }
  })

  it('父会话无活跃 run 时后台完成写 pendingSubagentNotices 而非追加用户消息', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('background result')),
      isSessionActive: () => false,
    }
    const result = await runSubAgent(deps, state, {
      agentType: 'general',
      prompt: 'p',
      background: true,
    })
    expect(result._tag).toBe('running')
    await vi.waitFor(
      async () => {
        const row = await getSession(db, session.id)
        expect(row?.metadata.pendingSubagentNotices?.length).toBe(1)
      },
      { timeout: 10_000 },
    )
    const row = await getSession(db, session.id)
    expect(row?.metadata.pendingSubagentNotices?.[0]).toContain('background result')
    const stored = await getMessages(db, session.id)
    const synthetic = stored.filter(
      (m) =>
        m.role === 'user' &&
        m.content.some((p) => p._tag === 'text' && p.text.includes('<task id=')),
    )
    expect(synthetic).toHaveLength(0)
  })

  it('P1：子 run 注册进宿主跟踪器（含 parentSessionId/jobId），完成后注销', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const unregister = vi.fn()
    const registerChildRun = vi.fn(() => unregister)
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('child output')),
      registerChildRun,
    }
    const result = await runSubAgent(deps, state, {
      agentType: 'general',
      prompt: 'p',
      background: true,
    })
    expect(result._tag).toBe('running')
    expect(registerChildRun).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: expect.any(String),
        parentSessionId: session.id,
        jobId: expect.any(String),
        state: expect.anything(),
        deps: expect.anything(),
      }),
    )
    await vi.waitFor(() => expect(unregister).toHaveBeenCalled(), { timeout: 10_000 })
  })

  it('P1：同步子 run 同样注册并在返回前注销', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const unregister = vi.fn()
    const registerChildRun = vi.fn(() => unregister)
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('sync child')),
      registerChildRun,
    }
    const result = await runSubAgent(deps, state, { agentType: 'general', prompt: 'p' })
    expect(result._tag).toBe('success')
    expect(registerChildRun).toHaveBeenCalledWith(
      expect.objectContaining({ parentSessionId: session.id }),
    )
    expect(unregister).toHaveBeenCalled()
  })

  it('P2：父 run 信号上的 abort 联动监听器在子 run 结束后摘除（不随派发次数累积）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('child output'))
    const signal = state.abortController.signal
    const before = getEventListeners(signal, 'abort').length

    const running = await runSubAgent(deps, state, {
      agentType: 'general',
      prompt: 'p',
      background: true,
    })
    expect(running._tag).toBe('running')
    expect(getEventListeners(signal, 'abort').length).toBe(before + 1)

    await vi.waitFor(() => expect(getEventListeners(signal, 'abort').length).toBe(before), {
      timeout: 10_000,
    })

    const sync = await runSubAgent(deps, state, { agentType: 'general', prompt: 'p' })
    expect(sync._tag).toBe('success')
    expect(getEventListeners(signal, 'abort').length).toBe(before)
  })

  it('runSubAgents：并发上限取 config.agents.subagentConcurrency，结果有序且失败隔离', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = {
      ...makeMockDeps(db, () => mockTextStream('child')),
      config: { ...DEFAULT_CONFIG, agents: { subagentConcurrency: 1 } },
    }
    const results = await runSubAgents(deps, state, [
      { agentType: 'general', prompt: 'a' },
      { agentType: 'nonexistent', prompt: 'b' },
      { agentType: 'general', prompt: 'c' },
    ])
    expect(results).toHaveLength(3)
    expect(results[0]?._tag).toBe('success')
    expect(results[1]?._tag).toBe('error')
    expect(results[2]?._tag).toBe('success')

    const abortedState = makeState(session, messages)
    abortedState.abortController.abort()
    const abortedResults = await runSubAgents(deps, abortedState, [
      { agentType: 'general', prompt: 'a' },
      { agentType: 'general', prompt: 'b' },
    ])
    expect(abortedResults).toHaveLength(2)
    expect(abortedResults.every((r) => r._tag === 'error')).toBe(true)
  })

  it('runSubAgents：并发上限 2 时两个子 run 重叠执行（此前批量派发串行）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    let inFlight = 0
    let maxInFlight = 0
    const deps = {
      ...makeMockDeps(db, () => {
        async function* gen(): AsyncGenerator<StreamChunk> {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 100))
          inFlight -= 1
          yield { _tag: 'text', text: 'child' } as const
          yield { _tag: 'done' } as const
        }
        return gen()
      }),
      config: { ...DEFAULT_CONFIG, agents: { subagentConcurrency: 2 } },
    }
    const results = await runSubAgents(deps, state, [
      { agentType: 'general', prompt: 'a' },
      { agentType: 'general', prompt: 'b' },
    ])
    expect(results.every((r) => r._tag === 'success')).toBe(true)
    expect(maxInFlight).toBe(2)
  })

  it('未知 agentType 返回 error', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('x'))
    const result = await runSubAgent(deps, state, { agentType: 'nonexistent', prompt: 'p' })
    expect(result._tag).toBe('error')
    if (result._tag === 'error') expect(result.error).toMatch(/Unknown agent type/i)
  })

  it('P2-5：父工具集全禁时子 agent 不拿 def 固定名单', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config = { ...state.config, tools: [] }
    const sent: Array<{ tools?: Array<{ name: string }> }> = []
    const deps = makeMockDeps(db, ((_ctx: unknown, req: { tools?: Array<{ name: string }> }) => {
      sent.push(req)
      return mockTextStream('child output')
    }) as never)
    const result = await runSubAgent(deps, state, { agentType: 'coder', prompt: 'p' })
    expect(result._tag).toBe('success')
    const names = (sent[0]?.tools ?? []).map((t) => t.name).sort()
    expect(names).toEqual(['yield'])
  })
})

describe('agentLoop tool-mode metrics (spec §16.5)', () => {
  it('工具执行后记录 metrics 到 DB', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    for await (const _ev of agentLoop(state, deps)) {
    }
    const ms = await getToolMetrics(db, 'mock', 'read')
    expect(ms).toHaveLength(1)
    expect(ms[0]).toMatchObject({
      model: 'mock',
      tool: 'read',
      mode: 'default',
      attempts: 1,
      successes: 1,
      failures: 0,
    })
  })

  it('失败的工具调用记录为 failure', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    deps.toolRegistry = createToolRegistry()
    for await (const _ev of agentLoop(state, deps)) {
    }
    const ms = await getToolMetrics(db, 'mock', 'read')
    expect(ms).toHaveLength(1)
    expect(ms[0]).toMatchObject({ attempts: 1, successes: 0, failures: 1 })
  })

  it('edit 历史成功率高时注入 hashline 偏好到 system prompt', async () => {
    for (let i = 0; i < 9; i++) await recordToolMetrics(db, 'mock', 'edit', 'hashline', true, 100)
    await recordToolMetrics(db, 'mock', 'edit', 'hashline', false, 100)
    for (let i = 0; i < 6; i++) await recordToolMetrics(db, 'mock', 'edit', 'diff', false, 100)
    for (let i = 0; i < 4; i++) await recordToolMetrics(db, 'mock', 'edit', 'diff', true, 100)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.tools = [editTool]
    const deps = makeMockDeps(db, () => mockTextStream('ok'))
    for await (const _ev of agentLoop(state, deps)) {
    }
    const details = await getLLMSegments(db, session.id)
    expect(details[0]?.systemPrompt).toContain('hashline')
  })

  it('数据不足时不注入偏好（用默认 diff）', async () => {
    await recordToolMetrics(db, 'mock', 'edit', 'hashline', true, 100)
    await recordToolMetrics(db, 'mock', 'edit', 'hashline', true, 100)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.tools = [editTool]
    const deps = makeMockDeps(db, () => mockTextStream('ok'))
    for await (const _ev of agentLoop(state, deps)) {
    }
    const details = await getLLMSegments(db, session.id)
    expect(details[0]?.systemPrompt).not.toContain('Tool-mode preference')
  })
})

describe('compactContext (手动 /compact)', () => {
  it('触发 runCompaction、标记 compaction 段、不进入对话 LLM 循环', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `message ${i} `.repeat(100) }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('unused'))
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, keepRecentTokens: 0 },
    }

    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of compactContext(state, deps)) {
        events.push(ev)
      }
    } finally {
      spy.mockRestore()
    }

    expect(state.pendingSegmentTrigger).toBe('compaction')
    const notice = events.find((e) => e._tag === 'text_delta')
    expect(notice).toBeDefined()
    if (notice?._tag === 'text_delta') {
      expect(notice.text).toContain('compacted')
    }
    expect(events.some((e) => e._tag === 'tool_call_start')).toBe(false)
    expect(events.filter((e) => e._tag === 'text_delta')).toHaveLength(1)
  })

  it('压缩成功后发出 compaction_done 事件并分发 session:compact hook', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `message ${i} `.repeat(100) }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const hookRunner = createHookRunner()
    const compactHandler = vi.fn((data) => data)
    hookRunner.on('session:compact', compactHandler)
    const deps = makeMockDepsWithHooks(db, () => mockTextStream('unused'), hookRunner)
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, keepRecentTokens: 0 },
    }

    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of compactContext(state, deps)) {
        events.push(ev)
      }
    } finally {
      spy.mockRestore()
    }

    const done = events.find((e) => e._tag === 'compaction_done')
    expect(done).toBeDefined()
    let compactedCount = 0
    let keptCount = 0
    if (done?._tag === 'compaction_done') {
      expect(done.summary).toContain('Compacted summary')
      expect(done.archiveId).toBeTruthy()
      expect(done.compactedCount).toBeGreaterThan(0)
      expect(done.keptCount).toBeGreaterThanOrEqual(0)
      compactedCount = done.compactedCount
      keptCount = done.keptCount
    }
    expect(compactHandler).toHaveBeenCalledTimes(1)
    const payload = compactHandler.mock.calls[0]?.[0] as { before: number; after: number }
    expect(payload.before).toBe(compactedCount)
    expect(payload.after).toBe(keptCount)
  })

  it('压缩失败时抛错由调用方处理（不静默吞错）', async () => {
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `message ${i} `.repeat(100) }],
      })
    }
    const deps = makeMockDeps(db, () => mockTextStream('unused'))
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, keepRecentTokens: 0 },
    }
    const state = makeState(session, await getMessages(db, session.id))
    await expect(
      (async () => {
        for await (const _ev of compactContext(state, deps)) {
        }
      })(),
    ).rejects.toThrow()
    expect(state.pendingSegmentTrigger).toBeUndefined()
  })
})

describe('agentLoop 压缩退化监测 (degradation-monitor)', () => {
  it('压缩后连续 3 条空回复触发退化警告（不中断循环）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockEmptyStream())
    state.postCompactionMonitor = { remaining: 5, noTextStreak: 0 }

    let warningRun = -1
    for (let run = 0; run < 3; run++) {
      const events: AgentEvent[] = []
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }
      if (
        events.some(
          (e) =>
            e._tag === 'error' &&
            e.error._tag === 'unexpected' &&
            e.error.message.includes('degraded after compaction'),
        )
      ) {
        warningRun = run
      }
      expect(events.some((e) => e._tag === 'done')).toBe(true)
    }

    expect(warningRun).toBe(2)
    expect(state.postCompactionMonitor).toBeDefined()
    expect(state.postCompactionMonitor?.noTextStreak).toBe(3)
  })

  it('有 tool_call 的回复不触发退化警告（工具调用轮次不算沉默）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    state.postCompactionMonitor = { remaining: 5, noTextStreak: 2 }

    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }

    expect(
      events.some(
        (e) =>
          e._tag === 'error' &&
          e.error._tag === 'unexpected' &&
          e.error.message.includes('degraded after compaction'),
      ),
    ).toBe(false)
    expect(events.some((e) => e._tag === 'done')).toBe(true)
    expect(state.postCompactionMonitor?.noTextStreak).toBe(2)
  })

  it('remaining 耗尽后停止监测', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockEmptyStream())
    state.postCompactionMonitor = { remaining: 1, noTextStreak: 1 }

    for (let run = 0; run < 2; run++) {
      for await (const _ev of agentLoop(state, deps)) {
      }
    }
    expect(state.postCompactionMonitor).toBeUndefined()
  })
})
