import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ChatRequest } from '../shared/types/llm.js'
import { bodyFrom } from './protocols/openai-compat.js'
import { buildInternalRequest, chat, chatStream, toInternalMessage } from './provider.js'
import { createRegistry, registerProvider } from './registry.js'
import { isLLMError } from './schema/errors.js'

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

const SSE_WITH_USAGE =
  'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
  'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n'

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
    expect(chunks.filter((c) => c._tag === 'tool_call_end')).toHaveLength(1)
    const end = chunks.find((c) => c._tag === 'tool_call_end') as
      | { argumentsFinal?: string }
      | undefined
    expect(end?.argumentsFinal).toBe('{"x":1}')
  })
  it('propagates finish_reason through the done chunk', async () => {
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

  it('applies provider and wildcard-model compat to the outgoing request body', async () => {
    const registry = createRegistry()
    registerProvider(registry, {
      name: 'compat',
      baseURL: 'https://compat',
      apiKey: 'k',
      compat: {
        maxTokensField: 'max_completion_tokens',
        reasoningParam: 'none',
        extraBody: { store: false },
      },
      modelOverrides: {
        'gpt-5*': { compat: { maxTokensField: 'max_tokens', extraBody: { safety: 'low' } } },
      },
    })
    const bodies: Array<Record<string, unknown>> = []
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return new Response(SSE_WITH_USAGE, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch
    const ctx = { registry, fetchImpl }
    const requestWithReasoning: ChatRequest = {
      ...request(),
      maxTokens: 50,
      reasoningEffort: 'high',
      reasoningParam: 'reasoning_effort',
    }
    for await (const _chunk of chatStream(ctx, requestWithReasoning, {
      provider: 'compat',
      model: 'gpt-5-mini',
    })) {
    }
    expect(bodies[0]?.max_tokens).toBe(50)
    expect('max_completion_tokens' in (bodies[0] ?? {})).toBe(false)
    expect('reasoning_effort' in (bodies[0] ?? {})).toBe(false)
    expect('enable_thinking' in (bodies[0] ?? {})).toBe(false)
    expect(bodies[0]?.store).toBe(false)
    expect(bodies[0]?.safety).toBe('low')

    for await (const _chunk of chatStream(
      ctx,
      { ...requestWithReasoning, model: 'other' },
      { provider: 'compat', model: 'other' },
    )) {
    }
    expect(bodies[1]?.max_completion_tokens).toBe(50)
    expect('max_tokens' in (bodies[1] ?? {})).toBe(false)
    expect('reasoning_effort' in (bodies[1] ?? {})).toBe(false)
    expect(bodies[1]?.store).toBe(false)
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

describe('provider stream watchdog', () => {
  it('times out missing first event and idle gaps as retryable Transport timeouts', async () => {
    const registry = createRegistry()
    registerProvider(registry, { name: 'silent', baseURL: 'https://silent', apiKey: 'k' })
    const hangingCtx = {
      registry,
      fetchImpl: (async () =>
        new Response(new ReadableStream<Uint8Array>({ start() {} }), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })) as unknown as typeof fetch,
      streamTimeouts: { firstEventMs: 20, idleMs: 20 },
    }
    const gen = chatStream(hangingCtx, request(), { provider: 'silent', model: 'm1' })
    const firstErr = await gen.next().then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(isLLMError(firstErr)).toBe(true)
    if (isLLMError(firstErr)) {
      expect(firstErr.reason._tag).toBe('Transport')
      if (firstErr.reason._tag === 'Transport') expect(firstErr.reason.kind).toBe('timeout')
    }

    const encoder = new TextEncoder()
    const partialCtx = {
      registry,
      fetchImpl: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'),
              )
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )) as unknown as typeof fetch,
      streamTimeouts: { firstEventMs: 20, idleMs: 20 },
    }
    const gen2 = chatStream(partialCtx, request(), { provider: 'silent', model: 'm1' })
    const first = await gen2.next()
    expect(first.done).toBe(false)
    const idleErr = await gen2.next().then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(isLLMError(idleErr)).toBe(true)
    if (isLLMError(idleErr)) {
      expect(idleErr.reason._tag).toBe('Transport')
      if (idleErr.reason._tag === 'Transport') expect(idleErr.reason.kind).toBe('timeout')
    }
  })
})

describe('provider concurrency limit', () => {
  it('queues calls beyond maxConcurrent and releases slots in order', async () => {
    const registry = createRegistry()
    registerProvider(registry, {
      name: 'limited',
      baseURL: 'https://limited',
      apiKey: 'k',
      maxConcurrent: 1,
    })
    const started: number[] = []
    const releases: Array<() => void> = []
    let call = 0
    const encoder = new TextEncoder()
    const ctx = {
      registry,
      fetchImpl: (async () => {
        const idx = call++
        started.push(idx)
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            releases[idx] = () => {
              controller.enqueue(
                encoder.encode(
                  'data: {"choices":[{"delta":{"content":"x"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n',
                ),
              )
              controller.close()
            }
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }) as unknown as typeof fetch,
    }
    const opts = { provider: 'limited', model: 'm1' }
    const drain = async (): Promise<void> => {
      for await (const _chunk of chatStream(ctx, request(), opts)) {
      }
    }
    const p1 = drain()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    const p2 = drain()
    await new Promise((r) => setTimeout(r, 0))
    expect(started).toEqual([0])
    releases[0]?.()
    await p1
    await vi.waitFor(() => expect(started).toHaveLength(2))
    releases[1]?.()
    await p2
    expect(started).toEqual([0, 1])
  })

  it('releases the slot when a request fails before streaming', async () => {
    const registry = createRegistry()
    registerProvider(registry, {
      name: 'fail-once',
      baseURL: 'https://fail-once',
      apiKey: 'k',
      maxConcurrent: 1,
    })
    let calls = 0
    const ctx = {
      registry,
      fetchImpl: (async () => {
        calls += 1
        if (calls === 1) return new Response('boom', { status: 400 })
        return new Response(SSE_WITH_USAGE, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }) as unknown as typeof fetch,
    }
    const opts = { provider: 'fail-once', model: 'm1' }
    await expect(chat(ctx, request(), opts)).rejects.toBeDefined()
    await expect(chat(ctx, request(), opts)).resolves.toBe('ok')
    expect(calls).toBe(2)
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

  it('maps ChatRequest.promptCacheKey into generation', () => {
    const req: ChatRequest = {
      model: 'm1',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      promptCacheKey: 'session-9',
    }
    const internal = buildInternalRequest(req, 'mock', 'm1')
    expect(internal.generation?.promptCacheKey).toBe('session-9')
  })

  it('maps reasoning effort and param into generation', () => {
    const req: ChatRequest = {
      model: 'm1',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      reasoningEffort: 'low',
      reasoningParam: 'enable_thinking',
    }
    const internal = buildInternalRequest(req, 'mock', 'm1')
    expect(internal.generation?.reasoningEffort).toBe('low')
    expect(internal.generation?.reasoningParam).toBe('enable_thinking')
  })
})
