import { getEventListeners } from 'node:events'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DB } from '../db/client.js'
import { projects, sessions, usageEvents } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import * as provider from '../llm/provider.js'
import { createRegistry, registerProvider } from '../llm/registry.js'
import { createHookRunner } from '../plugins/hooks.js'
import type { HookRunner } from '../plugins/types.js'
import { appendMessage, createSession, getMessages } from '../session/index.js'
import { getLLMSegments } from '../session/segments.js'
import { consumeBudgetPauseMarker } from '../session/session.js'
import { generateId } from '../shared/index.js'
import type { AgentEvent, AgentState, AgentStatus } from '../shared/types/agent.js'
import type { StreamChunk } from '../shared/types/llm.js'
import type { Message, Session, SessionMetadata } from '../shared/types/message.js'
import { createStreamRuleChecker } from '../stream-rules/index.js'
import { editTool } from '../tools/builtin/edit.js'
import { createDefaultRegistry, createToolRegistry } from '../tools/index.js'
import { autoAllowChecker } from '../tools/permission.js'
import { listTools } from '../tools/registry.js'
import { pauseAgent } from './agent.js'
import { BUILTIN_AGENTS, createAgentRegistry } from './agents/index.js'
import { DEFAULT_CONFIG } from './config.js'
import type { LoopDeps } from './loop.js'
import { agentLoop, compactContext, runSubAgent, runSubAgents } from './loop.js'
import { getToolMetrics, recordToolMetrics } from './metrics.js'
import { buildRegistryFromConfig } from './provider-registry.js'

function mockTextStream(text: string): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield { _tag: 'text', text } as const
    yield { _tag: 'done' } as const
  }
  return gen()
}

/** 空回复流：仅 done，无 text 无 tool_call。模拟压缩后 agent "沉默退化"。 */
function mockEmptyStream(): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield { _tag: 'done' } as const
  }
  return gen()
}

/** summarizer 摘要流：createSummarizer 仅消费 text chunk 拼成 summary。 */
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

// 模型流被截断：工具 arguments 是不完整 JSON → 协议层标记 _parseError 后
// 正常发出 tool_call_end（而非抛错），agent loop 应透明跳过该调用并继续，
// 让模型下轮重新生成（而非持久化注定被 sanitize 丢弃的 orphan tool 消息）。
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

// 模型响应被 max_tokens 截断：finish_reason=length，本轮无 tool_call。
// agent loop 不应当成正常 completed，否则被截断的半截回答会静默成功。
function mockLengthTruncatedStream(): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield { _tag: 'text', text: '这是一段被截断的回答' } as const
    yield { _tag: 'done', finishReason: 'length' } as const
  }
  return gen()
}

// context-overflow 错误流：turn0 返回带 classification 的溢出错误，turn1 恢复正常文本。
// 用于验证响应式溢出恢复（压缩后重试成功）。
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

// 持续 context-overflow 错误流：每次调用都返回溢出错误。
// 用于验证最多重试 1 次（第二次不再压缩，直接透传 error）。
function mockOverflowOnlyStream(): AsyncGenerator<StreamChunk> {
  async function* gen() {
    yield {
      _tag: 'error',
      error: { message: 'prompt is too long', classification: 'context-overflow' },
    } as const
  }
  return gen()
}

// 两轮工具调用 + 一轮文本：turn0/turn1 均抵达压缩检查点，turn2 完成。
// 用于验证 compactionDeadEnd 后第二轮不再重复触发自动压缩。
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

/** 构建含内置 agent 的注册表（runSubAgent 按 agentType 派发需要）。 */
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

describe('agentLoop', () => {
  // TTSR 流规则命中（regex 子集）：首轮流输出违规文本 → 丢弃（不持久化
  // assistant）、发 stream_discarded、注入规则 steering；同点重试后正常完成。
  // 第二次请求的消息序列里应能找到注入的规则文本（插在最后一条 user 之前）。
  it('discards and retries the turn when a stream rule matches', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const seenRequests: Array<{ messages: { role: string; content: string }[] }> = []
    let call = 0
    // 形态对齐真实 chatStream（async function*：调用同步返回 AsyncGenerator，
    // 而非 Promise<AsyncGenerator>）。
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
    // 中断事件已发出，且重试轮完成
    const discard = events.find((e) => e._tag === 'stream_discarded')
    expect(discard && discard._tag === 'stream_discarded' ? discard.ruleName : null).toBe(
      'box-leak',
    )
    expect(events.some((e) => e._tag === 'done')).toBe(true)
    expect(call).toBe(2)
    // 违规输出被丢弃：第二次请求里无违规 assistant 原文（注入的规则指引允许
    // 含该词——指引本身就要提到它），且含注入的规则文本
    const second = seenRequests[1]?.messages ?? []
    expect(second.some((m) => m.content.includes('用 Box::leak 就行'))).toBe(false)
    expect(
      second.some((m) => m.role === 'system' && m.content.includes('stream-rule name="box-leak"')),
    ).toBe(true)
    // 持久化历史里也没有违规 assistant 文本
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
    // 每轮 LLM 调用后应通知调用详情已持久化
    expect(events.some((e) => e._tag === 'llm_detail')).toBe(true)
  })

  it('agentRolePrompt 覆盖 role section 但保留工具段', async () => {
    const messages = await getMessages(db, session.id)
    let capturedSystem = ''
    // 工厂捕获 loop 传入的 request.system（loop 调 streamFn(depsObj, request, info)）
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
    // 设置 primary agent role prompt
    state.config.agentRolePrompt = 'OVERRIDE_PLAN_ROLE'
    state.config.tools = ['read']
    state.tools = listTools(deps.toolRegistry, { config: {}, cwd: deps.cwd }).filter((t) =>
      state.config.tools.includes(t.name),
    )

    for await (const _event of agentLoop(state, deps)) {
      // 消费完
    }

    expect(capturedSystem).toContain('OVERRIDE_PLAN_ROLE')
    // 工具段仍保留（未被整段替换抹掉）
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

    // 回归：tool_call_start 必须携带解析后的真实入参，而非流式半成品的空 {}。
    // 旧实现在 tool-input-start 时就发 input:{}，导致前端渲染 "Read · " 等空标题卡
    // 且永不更新；解析完成后的真实入参再也没机会纠正该 part。
    const start = events.find(
      (e): e is Extract<AgentEvent, { _tag: 'tool_call_start' }> =>
        e._tag === 'tool_call_start' && e.id === 'tc1',
    )
    expect(start?.input).toEqual({ path: 'package.json' })

    // 回归：持久化的 tool_result 的 id 必须等于对应 tool_call 的 id，
    // 否则发给 provider 的 tool_call_id 与 assistant.tool_calls[].id 不匹配，
    // 触发 "invalid tool_call_id" 错误。
    const stored = await getMessages(db, session.id)
    const toolMsg = stored.find((m) => m.role === 'tool')
    expect(toolMsg).toBeDefined()
    const resultPart = toolMsg?.content.find((p) => p._tag === 'tool_result')
    expect(resultPart).toBeDefined()
    expect((resultPart as { id: string }).id).toBe('tc1')
  })

  it('工具参数解析失败时透明跳过而非中断会话', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockBadJsonToolThenTextStream())
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    // 不应中断会话（无 error 事件）
    expect(events.some((e) => e._tag === 'error')).toBe(false)
    // 解析失败的调用对系统完全透明：不发 tool_call_start（前端无半成品卡）、
    // 不发 tool_call_end（无 orphan 事件）。模型下轮重新生成即可修正一次性截断。
    expect(events.some((e) => e._tag === 'tool_call_start' && e.id === 'tc1')).toBe(false)
    expect(events.some((e) => e._tag === 'tool_call_end' && e.id === 'tc1')).toBe(false)
    // 会话应恢复并完成
    expect(events.some((e) => e._tag === 'text_delta' && e.text === 'Recovered.')).toBe(true)
    expect(events.some((e) => e._tag === 'done')).toBe(true)

    // 回归：解析失败的调用不应把 _raw/_parseError 容错标记泄漏到持久化消息。
    // 旧实现会把 { _parseError, _raw } 原样写进 assistant tool_call 入参并落库，
    // 刷新后被 FallbackToolView 平铺成 "_raw: }" / "_parseError: [object Object]"。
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
    // 回归：不应持久化无对应 assistant tool_call 的 orphan tool 消息——它会被
    // context.ts 的 sanitizeToolPairs 在重建上下文时丢弃，属注定无效的冗余 DB 写。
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
    // finish_reason=length 且无 tool_call：以前 loop 会判定 completed 并静默退出，
    // 导致半截回答看起来“成功”。现在应报 error，让截断可见。
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockLengthTruncatedStream())
    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }
    // 不应静默完成
    expect(events.some((e) => e._tag === 'done')).toBe(false)
    // 应报错
    expect(events.some((e) => e._tag === 'error')).toBe(true)
    expect(state.status._tag).toBe('stopped')
    if (state.status._tag === 'stopped') {
      expect(state.status.reason).toBe('error')
    }
  })

  it('drains steering messages before LLM call', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.steeringQueue.push('Be extra careful')
    const deps = makeMockDeps(db, () => mockTextStream('ok'))
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    expect(state.steeringQueue).toEqual([])
  })

  it('steering 消息插入最后一条 user 消息之前（非末尾）', async () => {
    // workflowz/steer 注入的 system notice 必须在相关 user 消息之前，
    // 否则模型在该 turn 忽略它（oh-my-pi magic-keyword fix）。
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: '请workflowz帮我重构' }],
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.steeringQueue.push('<workflow-notice>use task tool</workflow-notice>')

    // 捕获传给 chatStream 的 request，检查 messages 中 system/user 顺序
    let capturedMessages: Array<{ role: string }> = []
    const captureDeps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('ok')),
      chatStream: ((_ctx: unknown, request: { messages: Array<{ role: string }> }) => {
        capturedMessages = request.messages
        return mockTextStream('ok')
      }) as unknown as LoopDeps['chatStream'],
    }
    for await (const _ev of agentLoop(state, captureDeps)) {
      // consume
    }

    // 找到 steering system 消息（排除 idx 0 的顶层 system prompt）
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
    // mockToolThenTextStream：turn0 工具调用，turn1 文本回复 → 两轮 LLM 调用
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    // 两轮调用、前缀不变 → 单段两 call
    expect(state.segments).toHaveLength(1)
    const seg = state.segments[0]
    if (!seg) throw new Error('missing segment')
    expect(seg.trigger).toBe('initial')
    expect(seg.calls).toHaveLength(2)
    expect(seg.systemPrompt).toBeTruthy()
    expect(seg.tools).toEqual([])
    // 段内 call 不含 messages/systemPrompt（轻量）
    const c0 = seg.calls[0]
    if (!c0) throw new Error('missing call 0')
    // turn0 为工具调用轮：无文本回复，responseText 为空
    expect(c0.responseText).toBe('')
    expect(c0.latency.total).toBeGreaterThanOrEqual(0)
    const c1 = seg.calls[1]
    if (!c1) throw new Error('missing call 1')
    // turn1 为文本回复轮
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
      // consume
    }
    expect(state.segments).toHaveLength(1)
    const seg = state.segments[0]
    const call = seg?.calls[0]
    if (!call) throw new Error('missing call')
    expect(call.usage).toEqual({ input: 10, output: 5, cacheRead: 2 })
    expect(call.thinking).toBe('let me think')
    expect(call.responseText).toBe('answer')
  })

  // 回退链在首个 chunk 前切到 fallback 目标时，usage chunk 自带该路由（chatStream
  // 标注）：账本行与成本归属实际服务方、按其价目计价——此前一律按请求路由记账。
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
      // consume
    }
    const rows = await db.db.select().from(usageEvents).where(eq(usageEvents.sessionId, session.id))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ provider: 'backup', model: 'small' })
    // 1000/1000×$1 + 500/1000×$2 = $2（按 backup 价目；按请求路由 mock 记则是 $15）
    expect(rows[0]?.cost).toBeCloseTo(2, 6)
    // 段元数据仍记录会话请求的模型（段按「会话用哪个模型」切分）
    expect(state.segments[0]).toMatchObject({ provider: 'mock', model: 'mock' })
  })

  it('中途 model 变化 → 开新段 trigger=model_change', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('hi'))
    // 先跑一轮建立首段
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    expect(state.segments).toHaveLength(1)
    // 切换模型后再跑一轮（agentLoop 可重复进入：重置 status 并从 DB 重读消息）
    state.config.model = 'other-model'
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    expect(state.segments).toHaveLength(2)
    const seg2 = state.segments[1]
    if (!seg2) throw new Error('missing segment 2')
    expect(seg2.trigger).toBe('model_change')
    expect(seg2.model).toBe('other-model')
  })

  it('P3：budgetPause 超支暂停 run，恢复后不再因预算重复暂停', async () => {
    // 会话绑定项目 proj-1，项目预算 $10，账本里本项目已 $11。
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 1000,
      outputTokens: 0,
      cacheRead: 0,
      cost: 11,
      timestamp: Date.now(),
    })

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
    // 消费到暂停事件（预算超支 pause → status_change + 持久化 → 等待恢复）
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

    // 模拟用户点「恢复」：状态置 running，loop 继续执行到 done。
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
    // 恢复后正常出文本，未被再次暂停
    expect(events.some((e) => e._tag === 'text_delta' && e.text === 'still running')).toBe(true)
    expect(
      events.filter((e) => e._tag === 'status_change' && e.status._tag === 'paused'),
    ).toHaveLength(1)
  })

  it('P2-3：预算暂停原因落盘；重建 run 消费标记后不再暂停（热更新/重启场景）', async () => {
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 1000,
      outputTokens: 0,
      cacheRead: 0,
      cost: 11,
      timestamp: Date.now(),
    })

    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('after restart')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 10, budgetAction: 'pause' },
      },
      budgetPause: true,
    }

    // —— 第一个 run：跑到预算暂停 ——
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

    // 模拟重启：abort + 置 stopped 唤醒 waitForResume；generator 继续执行时会先完成
    // 落盘（markBudgetPause 在 waitForResume 之前），随后在下一轮顶部因 aborted 退出。
    state.abortController.abort()
    state.status = { _tag: 'stopped', reason: 'aborted' }
    guard = 0
    while (!pull.done && guard < 30) {
      pull = await gen.next()
      guard += 1
    }
    expect(pull.done).toBe(true)
    // 暂停原因已落盘
    const row = await db.db.query.sessions.findFirst({ where: eq(sessions.id, session.id) })
    const meta = (row?.metadata ?? {}) as SessionMetadata
    expect(typeof meta.budgetPauseReason).toBe('string')

    // —— 重建 run（chat 路由同款还原逻辑）——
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
    // 标记已被消费（单次语义）：再次消费返回 null
    expect(await consumeBudgetPauseMarker(db, session.id)).toBeNull()
  })

  it('P2-2：金额轴超支暂停时，价格未知调用并入暂停文案（口径低估不静默）', async () => {
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    // 一条 $11 已超支 + 一条价格未知（按 $0 计）——金额口径存在低估。
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 1000,
      outputTokens: 0,
      cacheRead: 0,
      cost: 11,
      timestamp: Date.now(),
    })
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 100,
      outputTokens: 0,
      cacheRead: 0,
      cost: null,
      timestamp: Date.now(),
    })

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
      await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
      session = await createSession(db, 'test', 'proj-1')
      await appendMessage(db, session.id, {
        role: 'user',
        content: [{ _tag: 'text', text: 'Hello' }],
      })
      await db.db.insert(usageEvents).values({
        callId: generateId(),
        projectId: 'proj-1',
        provider: 'mock',
        model: 'mock',
        inputTokens: 100,
        outputTokens: 0,
        cacheRead: 0,
        cost: null,
        timestamp: Date.now(),
      })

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
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: null,
      provider: 'mock',
      model: 'mock',
      inputTokens: 1000,
      outputTokens: 0,
      cacheRead: 0,
      cost: 11,
      timestamp: Date.now(),
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('no pause')),
      config: {
        ...DEFAULT_CONFIG,
        usage: { monthlyBudgetUsd: 10, budgetAction: 'pause' },
      },
      // 不注入 budgetPause：CLI print 路径语义
    }
    const statuses: AgentStatus[] = []
    for await (const ev of agentLoop(state, deps)) {
      if (ev._tag === 'status_change') statuses.push(ev.status)
    }
    expect(statuses.some((s) => s._tag === 'paused')).toBe(false)
  })

  it('P0-3：budgetAbort 超支中止 run（硬封顶，产出 error 而非暂停挂起）', async () => {
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 1000,
      outputTokens: 0,
      cacheRead: 0,
      cost: 11,
      timestamp: Date.now(),
    })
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

    // 超支 → 硬中止：产出 error（含预算）且不产出文本（run 未继续执行）。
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
    // 其他项目的当月花费 $11：本会话项目预算未配置，但全局预算 $10 兜底。
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'another-project',
      provider: 'mock',
      model: 'mock',
      inputTokens: 1000,
      outputTokens: 0,
      cacheRead: 0,
      cost: 11,
      timestamp: Date.now(),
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
    // 会话绑定项目 proj-1，价格未知（cost=null）但 token 已超 500 预算。
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 400,
      outputTokens: 200,
      cacheRead: 0,
      cost: null,
      timestamp: Date.now(),
    })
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
    // 金额口径 cost 全空（$0），仅 token 口径能拦得住。
    expect(pausedReason).toContain('token 预算')
    expect(pausedReason).toContain('600')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('P：tokenBudgetAction=warn 时 token 超支不暂停（金额与 token 动作解耦）', async () => {
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 400,
      outputTokens: 200,
      cacheRead: 0,
      cost: null,
      timestamp: Date.now(),
    })
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps: LoopDeps = {
      ...makeMockDeps(db, () => mockTextStream('token over')),
      config: {
        ...DEFAULT_CONFIG,
        // 金额动作 pause、token 动作 warn：token 超支只告警，不暂停。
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
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    // 金额未超（$5 < $10），token 已超（600 > 500）。
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 400,
      outputTokens: 200,
      cacheRead: 0,
      cost: 5,
      timestamp: Date.now(),
    })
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

    // token 超支 → 按 tokenBudgetAction='abort' 硬中止，而非被 pause 分支降级为暂停。
    expect(events.some((e) => e._tag === 'error')).toBe(true)
    expect(events.some((e) => e._tag === 'status_change' && e.status._tag === 'paused')).toBe(false)
    expect(state.status._tag).toBe('stopped')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('P1：金额=abort、token=pause 时金额超支独立中止（不再被 token pause 分支降级）', async () => {
    await db.db.insert(projects).values({ id: 'proj-1', worktree: '/tmp/proj-1' })
    session = await createSession(db, 'test', 'proj-1')
    await appendMessage(db, session.id, {
      role: 'user',
      content: [{ _tag: 'text', text: 'Hello' }],
    })
    // 金额已超（$11 > $10），token 未超（100 < 500）。
    await db.db.insert(usageEvents).values({
      callId: generateId(),
      projectId: 'proj-1',
      provider: 'mock',
      model: 'mock',
      inputTokens: 100,
      outputTokens: 0,
      cacheRead: 0,
      cost: 11,
      timestamp: Date.now(),
    })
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

    // 金额超支 → 按 budgetAction='abort' 硬中止，而非被 token pause 分支降级为暂停。
    expect(events.some((e) => e._tag === 'error')).toBe(true)
    expect(events.some((e) => e._tag === 'status_change' && e.status._tag === 'paused')).toBe(false)
    expect(state.status._tag).toBe('stopped')
    expect(state.budgetPauseTriggered).toBe(true)
  })

  it('压缩失败时记录警告但不中断循环（非致命）', async () => {
    // 多塞几条 user 消息，使 findSafeCutPoint 能在较早的 user 边界切分，
    // compactMessages 非空 → 触发 summarizer → 空 registry 抛错 → 进入 catch。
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
    // turn0 工具调用轮 → 越过 done 提前返回、抵达压缩检查；turn1 文本回复 → 完成
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    // threshold:0 → shouldCompact 恒真；keepRecentTokens 极小 → 保留窗只留最后一条，
    // 其余进入待压缩集，确保 summarizer 被实际调用（空 registry 使其抛错）。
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

      // 压缩失败被记录（可观测），携带统一前缀
      expect(warnSpy).toHaveBeenCalled()
      const failCall = warnSpy.mock.calls.find((c) => String(c[0]).includes('[compaction] failed'))
      expect(failCall).toBeDefined()
      // 非致命：循环未中断，仍正常完成（无 error 事件）
      expect(events.some((e) => e._tag === 'done')).toBe(true)
      expect(events.some((e) => e._tag === 'error')).toBe(false)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('context-overflow 触发压缩后重试成功（第二次流返回正常文本）', async () => {
    // 塞入足够消息使压缩有内容（参考 compactContext 测试的消息量）
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // 主对话流：turn0 溢出错误，turn1 恢复正常文本
    const deps = makeMockDeps(db, () => mockOverflowThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, keepRecentTokens: 0 },
    }
    // summarizer 走模块默认 chatStream：spy 注入摘要流以避免真实 LLM 调用
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }

      // 压缩已发生：重试轮以 trigger=compaction 开新段
      const compactionSeg = state.segments.find((s) => s.trigger === 'compaction')
      expect(compactionSeg).toBeDefined()
      // 重试后正常完成
      expect(events.some((e) => e._tag === 'done')).toBe(true)
      // 重试的文本输出可见
      expect(
        events.some((e) => e._tag === 'text_delta' && e.text === 'Recovered after compaction.'),
      ).toBe(true)
      // 溢出错误被恢复，未透传给用户
      expect(events.some((e) => e._tag === 'error')).toBe(false)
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
    // 主对话流：每次都返回 overflow 错误（两次都溢出）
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

      // 第一次 overflow → 压缩 → 重试；第二次 overflow → 不再重试 → yield error
      const errors = events.filter((e) => e._tag === 'error')
      expect(errors).toHaveLength(1)
      // 循环因错误停止，未正常完成
      expect(events.some((e) => e._tag === 'done')).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('压缩后仍超阈值时设置 compactionDeadEnd 并发出非致命警告', async () => {
    // 塞入足够消息使压缩有内容可摘要（user/assistant 交替）
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // turn0 工具调用轮 → 越过 done 抵达压缩检查；turn1 文本 → 完成
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    // threshold:0 → shouldCompact 恒真（即使压缩后仍超）；keepRecentTokens 极小确保有内容可压缩
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, threshold: 0, keepRecentTokens: 1 },
    }
    // summarizer 走模块默认 chatStream：spy 注入摘要流以避免真实 LLM 调用
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }

      // 压缩成功但阈值恒真 → 标记死锁
      expect(state.compactionDeadEnd).toBe(true)
      // 发出非致命警告（error 事件，但未中断循环）
      const warning = events.find(
        (e) =>
          e._tag === 'error' &&
          e.error._tag === 'unexpected' &&
          e.error.message.includes('freed too little context'),
      )
      expect(warning).toBeDefined()
      // 非致命：循环仍正常完成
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
    // turn0/turn1 均为工具调用轮 → 两个压缩检查点；turn2 文本 → 完成
    const deps = makeMockDeps(db, () => mockTwoToolThenTextStream())
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, threshold: 0, keepRecentTokens: 1 },
    }
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    try {
      for await (const _ev of agentLoop(state, deps)) {
        // 消费
      }

      // turn0 压缩成功 → 死锁；turn1 因死锁跳过压缩 → summarizer（provider.chatStream
      // 仅被 summarizer 调用，主对话走 deps.chatStream）仅被调用一次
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
      // 第一轮：触发死锁
      for await (const _ev of agentLoop(state, deps)) {
        // 消费
      }
      expect(state.compactionDeadEnd).toBe(true)

      // 第二轮：模拟新用户消息 → agentLoop 重入 → 死锁标记应被重置。
      // 关闭压缩避免再次触发死锁，单独验证重置行为。
      deps.config = {
        ...DEFAULT_CONFIG,
        compaction: { ...DEFAULT_CONFIG.compaction, enabled: false },
      }
      for await (const _ev of agentLoop(state, deps)) {
        // 消费
      }
      expect(state.compactionDeadEnd).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('midTurnEnabled=false（默认）时工具后不触发中轮压缩', async () => {
    // 塞入足够消息使压缩有内容（与上方压缩测试一致的消息量）
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // turn0 工具调用轮 → 越过 done 提前返回、抵达中轮压缩检查；turn1 文本 → 完成
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    // 关闭 turn-end 自动压缩（enabled:false）以隔离中轮路径；midTurnEnabled=false（默认）。
    // threshold:0 使阈值恒真——若中轮未被 midTurnEnabled 闸住，summarizer 会被调用。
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
    // summarizer 走模块默认 chatStream：spy 检测是否被调用
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    try {
      for await (const _ev of agentLoop(state, deps)) {
        // 消费
      }
      // midTurnEnabled=false：summarizer 未被调用（中轮压缩未触发）
      expect(spy).not.toHaveBeenCalled()
      // 未开 compaction 段
      expect(state.segments.find((s) => s.trigger === 'compaction')).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })

  it('midTurnEnabled=true 且超阈值时工具后触发中轮压缩', async () => {
    // 塞入足够消息使压缩有内容（与上方压缩测试一致的消息量）
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `earlier msg ${i}` }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // turn0 工具调用轮 → 越过 done 提前返回、抵达中轮压缩检查；turn1 文本 → 完成
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    // 关闭 turn-end 自动压缩（enabled:false）以隔离中轮路径；开启 midTurnEnabled。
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
    // summarizer 走模块默认 chatStream：spy 注入摘要流以避免真实 LLM 调用
    const spy = vi.spyOn(provider, 'chatStream')
    spy.mockImplementation(() => mockSummaryStream('Compacted summary'))

    const events: AgentEvent[] = []
    try {
      for await (const ev of agentLoop(state, deps)) {
        events.push(ev)
      }
      // summarizer 被调用（中轮压缩触发）
      expect(spy).toHaveBeenCalled()
      // 压缩后以 trigger=compaction 开新段
      const compactionSeg = state.segments.find((s) => s.trigger === 'compaction')
      expect(compactionSeg).toBeDefined()
      // 中轮压缩透传 compaction_done（用户可知上下文被改写），其余 text_delta 静默，
      // 不复用 error/warning
      expect(events.some((e) => e._tag === 'compaction_done')).toBe(true)
      expect(events.some((e) => e._tag === 'error')).toBe(false)
      // 循环正常完成
      expect(events.some((e) => e._tag === 'done')).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})

// 暂停中的 run 只能靠「status 变更」唤醒 waitForResume，而 abort 路径不止一条：
// agentManager.abort/abortAgent 会同时置 stopped，但父→子 abort 联动
// （runSubAgent 的 onParentAbort）只 abort signal。暂停中的子 run 因此永久停在
// waitForResume 的 100ms 空转里——run 槽位不释放、父 run 的工具批次永不返回
// （会话随后 409 RUN_ACTIVE 锁死到进程重启）。
describe('暂停中的 run 被 abort（signal-only 路径）', () => {
  it('仅 abort signal（不改 status）→ 暂停等待退出，loop 收敛', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockTextStream('unused'))
    const gen = agentLoop(state, deps)
    // 进入暂停点：首轮顶部检测到 paused → yield status_change 后阻塞等待 resume
    state.status = { _tag: 'paused', pauseReason: 'test pause' }
    const first = await gen.next()
    expect(first.value?._tag).toBe('status_change')

    // 父 run abort 级联 / 热更新强杀：只 abort signal，不写 status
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
      // 失败兜底：解除挂起的等待，避免残留空转的 loop 拖住测试进程
      state.status = { _tag: 'stopped', reason: 'aborted' }
      await gen.next().catch(() => {})
    }
    expect(outcome).toBe('done')
  })

  it('父 run abort 级联到暂停中的子 run：子状态置 stopped 且 run 收敛', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)

    // 子 run 首轮被 gate 挂住：等测试把它置 paused 后再放行（次轮才到达暂停点）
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

    // 权限确认超时（timeoutAction=pause）等路径会把父 run 与全部子 run 一并暂停
    pauseAgent(childState as AgentState, 'permission timeout')
    release()

    // 子 run 落盘 paused 后才真正进入 waitForResume——以此确认它已停在暂停点
    const childSessionId = (childState as AgentState).session.id
    await vi.waitFor(
      async () => {
        const row = await db.db.query.sessions.findFirst({ where: eq(sessions.id, childSessionId) })
        expect((row?.metadata as SessionMetadata | null)?.lastRun?.status).toBe('paused')
      },
      { timeout: 10_000 },
    )

    // 父 run abort：级联只带 abort signal（不改子 run 的 status）
    state.abortController.abort()

    const outcome = await Promise.race([
      run.then(() => 'settled'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 3000)),
    ])
    if (outcome !== 'settled') {
      // 失败兜底：唤醒子 run，避免残留空转的 loop 拖住测试进程
      if (childState) childState.status = { _tag: 'stopped', reason: 'aborted' }
      await run.catch(() => {})
    }
    expect(outcome).toBe('settled')
    // abort 必须把暂停态清成 stopped：留着 paused 会让宿主/热更新影响面
    // 把已中止的 run 当作「可恢复的暂停」展示。
    expect(childState?.status._tag).toBe('stopped')
  })
})

describe('contextWindow 兜底与 token 预算同步', () => {
  it('provider 未声明 contextWindow 时回填保守估计、同步预算并告警（仅一次）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // makeMockDeps 使用空 registry {} → resolveRoute 抛错 → contextWindow 缺失
    const deps = makeMockDeps(db, () => mockTextStream('hi'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for await (const _ev of agentLoop(state, deps)) {
        // consume
      }
      // 预算从初始 100_000 同步到保守估计 32_000（mock 流无 usage → inputTokens=0 → max(0, 32_000)）
      expect(state.tokenBudget.total).toBe(32_000)
      // 告警触发且仅一次（WeakMap 按 agent 去重）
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
    // mock 流携带 usage：inputTokens=20_000 → 估计 max(40_000, 32_000)=40_000
    const streamWithUsage = async function* (): AsyncGenerator<StreamChunk> {
      yield { _tag: 'text', text: 'hi' } as const
      yield { _tag: 'usage', inputTokens: 20_000, outputTokens: 100 } as const
      yield { _tag: 'done' } as const
    }
    const deps = makeMockDeps(db, streamWithUsage)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for await (const _ev of agentLoop(state, deps)) {
        // consume
      }
      expect(state.tokenBudget.total).toBe(40_000)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('provider 已声明 contextWindow 时按真实值同步预算、不告警', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // 构建带 contextWindow 的真实 registry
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
        // consume
      }
      // 预算同步到真实 contextWindow 200_000，正常配置行为不被破坏
      expect(state.tokenBudget.total).toBe(200_000)
      // 未触发 contextWindow 回填告警
      const warnCalls = warnSpy.mock.calls.filter((c) =>
        String(c[0]).includes('未声明 contextWindow'),
      )
      expect(warnCalls).toHaveLength(0)
    } finally {
      warnSpy.mockRestore()
    }
  })

  // ── todo tag processing ──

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

    // state.todoPhases should be updated
    expect(state.todoPhases).toHaveLength(1)
    expect(state.todoPhases[0]?.name).toBe('Work')
    expect(state.todoPhases[0]?.tasks).toHaveLength(2)

    // todo_update event should be emitted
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
      // drain
    }

    // Steering queue should have an error message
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
      // consume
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
      // consume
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
    // mockToolThenTextStream yields a read tool call on turn 0
    expect(toolBeforeHandler).toHaveBeenCalledOnce()
    const callArg = toolBeforeHandler.mock.calls[0]?.[0] as { tool: string }
    expect(callArg.tool).toBe('read')
  })
})

describe('agentLoop task delegation (spec §12.3)', () => {
  // chatStream 调用序列：父派发 task → 子 agent 输出 → 父总结。
  function mockTaskDelegationStream(): () => AsyncGenerator<StreamChunk> {
    let call = 0
    return () => {
      const n = call++
      async function* gen() {
        if (n === 0) {
          // 父轮 0：派发 task 工具调用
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
          // 子 agent 轮：输出文本后结束
          yield { _tag: 'text', text: 'tests written' } as const
          yield { _tag: 'done' } as const
        } else {
          // 父轮 1：总结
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

    // 父派发了 task 工具调用
    const start = events.find((e) => e._tag === 'tool_call_start' && e.tool === 'task')
    expect(start).toBeTruthy()

    // task 返回子 agent 的输出与 sessionId
    const end = events.find((e) => e._tag === 'tool_call_end')
    expect(end).toBeTruthy()
    if (end && end._tag === 'tool_call_end') {
      expect(end.result._tag).toBe('success')
      if (end.result._tag === 'success') {
        expect(end.result.output).toContain('tests written')
        expect(end.result.metadata?.sessionId).toBeTruthy()
      }
    }

    // 父最终正常完成
    expect(events.some((e) => e._tag === 'done')).toBe(true)
  })

  it('creates an isolated child session in the DB', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config = { ...state.config, tools: ['task'] }
    const deps = makeMockDeps(db, mockTaskDelegationStream())
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    // 子会话标题取自 description
    const { listSessions } = await import('../session/index.js')
    const all = await listSessions(db)
    const child = all.find((s) => s.title === 'Test writer')
    expect(child).toBeTruthy()
    expect(child?.id).not.toBe(session.id)
  })

  it('子 agent 会话继承父会话 source（CLI 父会话派生子随父同树可见）', async () => {
    // 父会话改为 CLI 来源（c0de chat 场景）
    session = { ...session, source: 'cli' }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.config = { ...state.config, tools: ['task'] }
    const deps = makeMockDeps(db, mockTaskDelegationStream())
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    const { listAllSessions } = await import('../session/session.js')
    const { listSessions } = await import('../session/index.js')
    const child = (await listAllSessions(db)).find((s) => s.title === 'Test writer')
    expect(child).toBeTruthy()
    // 修复前子会话 source=null（被视为 web），会出现在 Web 会话树中且父不可见
    expect(child?.source).toBe('cli')
    // P1-2 CLI/Web 同树：持久 CLI 会话（含其子 agent）与 Web 会话同树展示；
    // 树内子会话嵌套在 CLI 父会话之下，来源徽标与父一致。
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
    // 注册必须先于返回 running（background 路径「返回即已可控制」）
    expect(registerChildRun).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: expect.any(String),
        parentSessionId: session.id,
        jobId: expect.any(String),
        state: expect.anything(),
        deps: expect.anything(),
      }),
    )
    // 后台任务结束后注销（父 run 结束后删除会话时中止仍可达）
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

    // 后台子 run：派发后（仍在跑）父 abort 必须仍能级联 → 监听器在场
    const running = await runSubAgent(deps, state, {
      agentType: 'general',
      prompt: 'p',
      background: true,
    })
    expect(running._tag).toBe('running')
    expect(getEventListeners(signal, 'abort').length).toBe(before + 1)

    // 子 run 结束（完成/出错/中止任一）后摘除——此前每个子 agent 留一个监听器，
    // 累积到 11 个即触发 Node 的 MaxListenersExceededWarning。
    await vi.waitFor(() => expect(getEventListeners(signal, 'abort').length).toBe(before), {
      timeout: 10_000,
    })

    // 同步子 run 同口径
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
    // 结果与入参一一对应（无空洞），单个任务失败不终止兄弟任务
    expect(results).toHaveLength(3)
    expect(results[0]?._tag).toBe('success')
    expect(results[1]?._tag).toBe('error')
    expect(results[2]?._tag).toBe('success')

    // 父 run 已中止：未启动的任务也必须以 error 结果占位（调用方无需处理 undefined）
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
    // fail-closed 全禁：配置解析结果为空（工作流 runner 与 chat 同口径传入），
    // def.tools 交集为空——写/执行能力不得被 coder 固定名单绕过。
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
      // consume
    }
    // read 工具执行成功 → 记录 read/default/success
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
    // mockToolThenTextStream 调 read 一个不存在的路径 → error
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    // 用空 toolRegistry：read 工具不存在 → 返回 error
    deps.toolRegistry = createToolRegistry()
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    const ms = await getToolMetrics(db, 'mock', 'read')
    expect(ms).toHaveLength(1)
    expect(ms[0]).toMatchObject({ attempts: 1, successes: 0, failures: 1 })
  })

  it('edit 历史成功率高时注入 hashline 偏好到 system prompt', async () => {
    // 预置 metrics：hashline 9/10 成功，diff 4/10 成功
    for (let i = 0; i < 9; i++) await recordToolMetrics(db, 'mock', 'edit', 'hashline', true, 100)
    await recordToolMetrics(db, 'mock', 'edit', 'hashline', false, 100)
    for (let i = 0; i < 6; i++) await recordToolMetrics(db, 'mock', 'edit', 'diff', false, 100)
    for (let i = 0; i < 4; i++) await recordToolMetrics(db, 'mock', 'edit', 'diff', true, 100)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.tools = [editTool]
    const deps = makeMockDeps(db, () => mockTextStream('ok'))
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    const details = await getLLMSegments(db, session.id)
    expect(details[0]?.systemPrompt).toContain('hashline')
  })

  it('数据不足时不注入偏好（用默认 diff）', async () => {
    // 仅 2 次 hashline 成功（< minSamples 5）→ 不达标，不注入
    await recordToolMetrics(db, 'mock', 'edit', 'hashline', true, 100)
    await recordToolMetrics(db, 'mock', 'edit', 'hashline', true, 100)

    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    state.tools = [editTool]
    const deps = makeMockDeps(db, () => mockTextStream('ok'))
    for await (const _ev of agentLoop(state, deps)) {
      // consume
    }
    const details = await getLLMSegments(db, session.id)
    expect(details[0]?.systemPrompt).not.toContain('Tool-mode preference')
  })
})

describe('compactContext (手动 /compact)', () => {
  it('触发 runCompaction、标记 compaction 段、不进入对话 LLM 循环', async () => {
    // 塞入足够消息使压缩有内容（参考 compact.test.ts 的消息量）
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

    // summarizer 走模块默认 chatStream：spy 注入摘要流以避免真实 LLM 调用。
    // 作用域仅限本测试（finally 恢复），不影响依赖「空 registry 抛错」的其它测试。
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

    // runCompaction 成功执行：state 标记下一段为 compaction
    expect(state.pendingSegmentTrigger).toBe('compaction')
    // 压缩完成通知（text_delta），明确告知压缩了消息
    const notice = events.find((e) => e._tag === 'text_delta')
    expect(notice).toBeDefined()
    if (notice?._tag === 'text_delta') {
      expect(notice.text).toContain('compacted')
    }
    // 不进入对话 turn 循环：compactContext 不产生 tool_call 事件，
    // 也不产生多轮 text_delta（仅一条压缩通知）
    expect(events.some((e) => e._tag === 'tool_call_start')).toBe(false)
    expect(events.filter((e) => e._tag === 'text_delta')).toHaveLength(1)
  })

  it('压缩成功后发出 compaction_done 事件并分发 session:compact hook', async () => {
    // 塞入足够消息使压缩有内容（参考 compact.test.ts 的消息量）
    for (let i = 0; i < 4; i++) {
      await appendMessage(db, session.id, {
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: [{ _tag: 'text', text: `message ${i} `.repeat(100) }],
      })
    }
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // 注入 hookRunner 以验证 session:compact hook 分发
    const hookRunner = createHookRunner()
    const compactHandler = vi.fn((data) => data)
    hookRunner.on('session:compact', compactHandler)
    const deps = makeMockDepsWithHooks(db, () => mockTextStream('unused'), hookRunner)
    deps.config = {
      ...DEFAULT_CONFIG,
      compaction: { ...DEFAULT_CONFIG.compaction, keepRecentTokens: 0 },
    }

    // summarizer 走模块默认 chatStream：spy 注入摘要流以避免真实 LLM 调用。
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

    // compaction_done 事件存在并携带压缩结果
    const done = events.find((e) => e._tag === 'compaction_done')
    expect(done).toBeDefined()
    let compactedCount = 0
    let keptCount = 0
    if (done?._tag === 'compaction_done') {
      expect(done.summary).toBe('Compacted summary')
      expect(done.archiveId).toBeTruthy()
      expect(done.compactedCount).toBeGreaterThan(0)
      expect(done.keptCount).toBeGreaterThanOrEqual(0)
      compactedCount = done.compactedCount
      keptCount = done.keptCount
    }
    // session:compact hook 被分发一次，payload.before/after 与事件计数一致
    expect(compactHandler).toHaveBeenCalledTimes(1)
    const payload = compactHandler.mock.calls[0]?.[0] as { before: number; after: number }
    expect(payload.before).toBe(compactedCount)
    expect(payload.after).toBe(keptCount)
  })

  it('压缩失败时抛错由调用方处理（不静默吞错）', async () => {
    // 塞入足够消息使 summarizer 被实际调用（否则 runCompaction 提前返回 nothing_to_compact）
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
    // 不 spy 摘要流 → 模块默认 chatStream + 空 registry → resolveRoute 抛错，
    // 错误向上传播由调用方处理（自动压缩路径会 console.warn）。
    await expect(
      (async () => {
        for await (const _ev of compactContext(state, deps)) {
          // consume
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
    // 模拟压缩成功后初始化监测器（与 compactContext 成功路径一致）
    state.postCompactionMonitor = { remaining: 5, noTextStreak: 0 }

    // 空回复（无 text 无 tool_call）会令 agentLoop 立即 completed 结束，
    // 故退化跨多次 agentLoop 重入累积（同一 state 持久化监测器）。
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
      // 每次重入都正常完成（警告不中断循环）
      expect(events.some((e) => e._tag === 'done')).toBe(true)
    }

    // 第 3 次空回复（noTextStreak 累积到 3）才触发警告
    expect(warningRun).toBe(2)
    // 监测器仍在活动（remaining=5-3=2>0，未耗尽）
    expect(state.postCompactionMonitor).toBeDefined()
    expect(state.postCompactionMonitor?.noTextStreak).toBe(3)
  })

  it('有 tool_call 的回复不触发退化警告（工具调用轮次不算沉默）', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    // mockToolThenTextStream：turn0 read 工具调用，turn1 文本回复
    const deps = makeMockDeps(db, () => mockToolThenTextStream())
    // 预置接近阈值的监测器：证明即使 noTextStreak 已近阈值，
    // 有 tool_call / 实质文本的轮次也不会触发警告。
    state.postCompactionMonitor = { remaining: 5, noTextStreak: 2 }

    const events: AgentEvent[] = []
    for await (const ev of agentLoop(state, deps)) {
      events.push(ev)
    }

    // 无退化警告
    expect(
      events.some(
        (e) =>
          e._tag === 'error' &&
          e.error._tag === 'unexpected' &&
          e.error.message.includes('degraded after compaction'),
      ),
    ).toBe(false)
    // 循环正常完成
    expect(events.some((e) => e._tag === 'done')).toBe(true)
    // 工具调用轮与文本轮均非空回复 → noTextStreak 不增长
    expect(state.postCompactionMonitor?.noTextStreak).toBe(2)
  })

  it('remaining 耗尽后停止监测', async () => {
    const messages = await getMessages(db, session.id)
    const state = makeState(session, messages)
    const deps = makeMockDeps(db, () => mockEmptyStream())
    // remaining 仅剩 1：本轮监测后即耗尽清除
    state.postCompactionMonitor = { remaining: 1, noTextStreak: 1 }

    for (let run = 0; run < 2; run++) {
      for await (const _ev of agentLoop(state, deps)) {
        // consume
      }
    }
    // 第 1 次重入后 remaining 归零 → 监测器清除；第 2 次不再监测
    expect(state.postCompactionMonitor).toBeUndefined()
  })
})
