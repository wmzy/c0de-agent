import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ChatRequest } from '../shared/types/llm.js'
import { bodyFrom } from './protocols/openai-compat.js'
import { buildInternalRequest, chat, chatStream, toInternalMessage } from './provider.js'
import { createRegistry, registerProvider } from './registry.js'

const sseFetch = (body: string): typeof fetch =>
  (async () =>
    new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })) as unknown as typeof fetch

const setup = (body: string) => {
  const registry = createRegistry()
  registerProvider(registry, { name: 'mock', baseURL: 'https://mock', apiKey: 'k' })
  const ctx = { registry, fetchImpl: sseFetch(body) }
  return ctx
}

const request = (): ChatRequest => ({
  model: 'm1',
  messages: [{ role: 'user', content: 'hi' }],
  stream: true,
})

/** 带 usage 的最小出流（text「ok」+ 3/2 用量）。 */
const SSE_WITH_USAGE =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n'

/** 主路由 a 恒 500、b 正常出流的两 provider 上下文（回退用例共用）。 */
function fallOverCtx(sse: string) {
  const registry = createRegistry()
  registerProvider(registry, { name: 'a', baseURL: 'https://a', apiKey: 'k' })
  registerProvider(registry, { name: 'b', baseURL: 'https://b', apiKey: 'k' })
  const seen: string[] = []
  const ctx = {
    registry,
    fetchImpl: (async (url: string) => {
      seen.push(url)
      if (url.includes('https://a')) return new Response('boom', { status: 500 })
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as unknown as typeof fetch,
  }
  return { ctx, seen }
}

/** a 为主、逐个尝试 fallbacks 的回退链（不重试、不等待）。 */
function chain(fallbacks: Array<{ provider: string; model: string }>) {
  return {
    primary: { provider: 'a', model: 'm1' },
    fallbacks,
    maxRetries: 0,
    retryDelay: 0,
    sleep: async () => {},
  }
}

describe('provider chatStream', () => {
  it('streams text deltas + usage + done (separate trailing usage chunk)', async () => {
    // Real OpenAI format: finish_reason chunk has NO usage; usage arrives in a
    // separate trailing chunk with choices: [] when stream_options.include_usage.
    const sse = [
      'data: {"choices":[{"delta":{"content":"hel"}}]}',
      'data: {"choices":[{"delta":{"content":"lo"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}',
    ]
      .map((l) => `${l}\n\n`)
      .join('')
    const ctx = setup(sse)
    const chunks = []
    for await (const c of chatStream(ctx, request(), { provider: 'mock', model: 'm1' })) {
      chunks.push(c)
    }
    const text = chunks
      .filter((c) => c._tag === 'text')
      .map((c) => (c as { text: string }).text)
      .join('')
    expect(text).toBe('hello')
    expect(chunks.some((c) => c._tag === 'done')).toBe(true)
    const usage = chunks.find((c) => c._tag === 'usage') as
      | { inputTokens: number; outputTokens: number; provider?: string; model?: string }
      | undefined
    expect(usage?.inputTokens).toBe(3)
    // usage chunk 标注产出它的路由（未回退 = 请求路由）
    expect(usage).toMatchObject({ provider: 'mock', model: 'm1' })
  })

  it('streams thinking from reasoning_content', async () => {
    const sse = 'data: {"choices":[{"delta":{"reasoning_content":"think"}}]}\n\n'
    const ctx = setup(sse)
    const chunks = []
    for await (const c of chatStream(ctx, request(), { provider: 'mock', model: 'm1' })) {
      chunks.push(c)
    }
    expect(chunks.some((c) => c._tag === 'thinking')).toBe(true)
  })

  it('streams a tool call through start/delta/end (single end)', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"t1","function":{"name":"echo","arguments":"{\\"x\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
    ]
      .map((l) => `${l}\n\n`)
      .join('')
    const ctx = setup(sse)
    const chunks = []
    for await (const c of chatStream(ctx, request(), { provider: 'mock', model: 'm1' })) {
      chunks.push(c)
    }
    expect(chunks.some((c) => c._tag === 'tool_call_start')).toBe(true)
    expect(chunks.some((c) => c._tag === 'tool_call_delta')).toBe(true)
    // Exactly one tool_call_end per tool (the finalized tool-call event).
    expect(chunks.filter((c) => c._tag === 'tool_call_end')).toHaveLength(1)
    const end = chunks.find((c) => c._tag === 'tool_call_end') as
      | { argumentsFinal?: string }
      | undefined
    expect(end?.argumentsFinal).toBe('{"x":1}')
  })
  it('propagates finish_reason through the done chunk', async () => {
    // finish_reason:"length" 表示响应被 max_tokens 截断。done chunk 必须带上
    // finishReason，否则 agent loop 无法区分“正常说完”与“被截断”，一律当
    // completed，导致被截断的半截回答静默成功。
    const sse = [
      'data: {"choices":[{"delta":{"content":"hel"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}',
    ]
      .map((l) => `${l}\n\n`)
      .join('')
    const ctx = setup(sse)
    const chunks = []
    for await (const c of chatStream(ctx, request(), { provider: 'mock', model: 'm1' })) {
      chunks.push(c)
    }
    const done = chunks.find((c) => c._tag === 'done') as { finishReason?: string } | undefined
    expect(done?.finishReason).toBe('length')
  })
  it('falls over past an unregistered fallback target instead of aborting', async () => {
    // 与 routing.runWithFallback 同型：回退目标未注册（apiKey 跨机不可解等被
    // 跳过注册）时应跳过它继续尝试后续目标，而非整条链被 NoRoute 击穿。
    const { ctx, seen } = fallOverCtx(SSE_WITH_USAGE)
    const chunks = []
    for await (const c of chatStream(ctx, request(), {
      provider: 'a',
      model: 'm1',
      fallback: chain([
        { provider: 'ghost', model: 'm1' },
        { provider: 'b', model: 'm1' },
      ]),
    })) {
      chunks.push(c)
    }
    const text = chunks
      .filter((c) => c._tag === 'text')
      .map((c) => (c as { text: string }).text)
      .join('')
    expect(text).toBe('ok')
    expect(seen.some((u) => u.includes('https://b'))).toBe(true)
  })

  it('tags the usage chunk with the fallback target that actually served the call', async () => {
    const { ctx } = fallOverCtx(SSE_WITH_USAGE)
    const chunks = []
    for await (const c of chatStream(ctx, request(), {
      provider: 'a',
      model: 'm1',
      fallback: chain([{ provider: 'b', model: 'm2' }]),
    })) {
      chunks.push(c)
    }
    expect(chunks.find((c) => c._tag === 'usage')).toMatchObject({
      provider: 'b',
      model: 'm2',
      inputTokens: 3,
      outputTokens: 2,
    })
  })
})

describe('provider chat (non-streaming)', () => {
  it('returns the joined text', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"foo"}}]}',
      'data: {"choices":[{"delta":{"content":"bar"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    ]
      .map((l) => `${l}\n\n`)
      .join('')
    const ctx = setup(sse)
    const text = await chat(ctx, request(), { provider: 'mock', model: 'm1' })
    expect(text).toBe('foobar')
  })

  it('reports stream usage to onUsage with the request route as owner', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"foo"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}',
    ]
      .map((l) => `${l}\n\n`)
      .join('')
    const ctx = setup(sse)
    const onUsage = vi.fn()
    const text = await chat(ctx, request(), { provider: 'mock', model: 'm1' }, { onUsage })
    expect(text).toBe('foo')
    expect(onUsage).toHaveBeenCalledTimes(1)
    expect(onUsage).toHaveBeenCalledWith({
      provider: 'mock',
      model: 'm1',
      inputTokens: 3,
      outputTokens: 2,
    })
  })

  it('attributes usage to the fallback target that served the call, not the requested route', async () => {
    const { ctx } = fallOverCtx(SSE_WITH_USAGE)
    const onUsage = vi.fn()
    const text = await chat(
      ctx,
      request(),
      { provider: 'a', model: 'm1', fallback: chain([{ provider: 'b', model: 'm2' }]) },
      { onUsage },
    )
    expect(text).toBe('ok')
    expect(onUsage).toHaveBeenCalledWith({
      provider: 'b',
      model: 'm2',
      inputTokens: 3,
      outputTokens: 2,
    })
  })

  it('does not report usage when the stream carries no usage chunk', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"foo"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    ]
      .map((l) => `${l}\n\n`)
      .join('')
    const ctx = setup(sse)
    const onUsage = vi.fn()
    await chat(ctx, request(), { provider: 'mock', model: 'm1' }, { onUsage })
    expect(onUsage).not.toHaveBeenCalled()
  })
})

describe('toInternalMessage image preservation', () => {
  // 回归：图片消息此前在 provider 边界被降级为 `[image: <mediaType>]` 文本
  // 占位符——base64 数据静默丢弃，模型收到的只是一行文本，多模态能力形同虚设
  // （前端附件、会话持久化、token 估算全部就绪，唯独最后一公里丢弃数据）。
  it('preserves image parts with mediaType and base64 data', () => {
    const msg: ChatMessage = {
      role: 'user',
      content: [
        { type: 'text', text: '看这张图' },
        { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
      ],
    }
    const internal = toInternalMessage(msg)
    expect(internal.content).toHaveLength(2)
    expect(internal.content[1]).toEqual({
      type: 'image',
      mediaType: 'image/png',
      data: 'iVBORw0KGgo=',
    })
  })

  it('carries a pure-image message (no text part) through unchanged', () => {
    const msg: ChatMessage = {
      role: 'user',
      content: [{ type: 'image', mediaType: 'image/jpeg', data: 'AA==' }],
    }
    const internal = toInternalMessage(msg)
    expect(internal.content).toHaveLength(1)
    expect(internal.content[0]).toEqual({ type: 'image', mediaType: 'image/jpeg', data: 'AA==' })
  })
})

describe('toInternalMessage tool-call-id preservation', () => {
  // 回归：context.ts 对 tool 消息返回 string content + toolCallId 字段。
  // toInternalMessage 必须在 string-content early return 之前处理 tool 消息，
  // 否则 toolCallId 丢失 → 发给 provider 的 tool 消息没有 tool_call_id →
  // "invalid tool_call_id"。
  it('preserves toolCallId for tool messages with string content', () => {
    const req: ChatRequest = {
      model: 'm1',
      messages: [
        {
          role: 'tool',
          content: '{"_tag":"success","output":"data"}',
          toolCallId: 'call_abc123',
        } as ChatMessage,
      ],
      stream: true,
    }
    const internal = buildInternalRequest(req, 'mock', 'm1')
    const body = bodyFrom(internal)
    const toolMsg = body.messages[0]
    expect(toolMsg?.role).toBe('tool')
    expect(toolMsg?.tool_call_id).toBe('call_abc123')
  })
})
