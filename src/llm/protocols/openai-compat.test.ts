import { describe, expect, it } from 'vitest'
import { isLLMError } from '../schema/errors.js'
import type { InternalRequest, Message, ToolDefinition } from '../schema/messages.js'
import { messageAssistant, messageUser } from '../schema/messages.js'
import { model } from '../schema/options.js'
import {
  bodyFrom,
  initialStepState,
  mapFinishReason,
  openAICompatRoute,
  parseChunk,
  step,
} from './openai-compat.js'

const request = (extra?: Partial<InternalRequest>): InternalRequest => ({
  model: model('gpt-4o', 'openai'),
  system: [{ type: 'text', text: 'be nice' }],
  messages: [messageUser('hi')],
  tools: [],
  ...extra,
})

describe('openai-compat bodyFrom', () => {
  it('builds a basic chat body with system message', () => {
    const body = bodyFrom(request())
    expect(body.model).toBe('gpt-4o')
    expect(body.stream).toBe(true)
    expect(body.messages[0]).toEqual({ role: 'system', content: 'be nice' })
    expect(body.messages[1]?.role).toBe('user')
  })

  it('writes prompt_cache_key only when generation.promptCacheKey is set', () => {
    const without = bodyFrom(request())
    expect('prompt_cache_key' in without).toBe(false)
    const withKey = bodyFrom(request({ generation: { promptCacheKey: 'session-123' } }))
    expect(withKey.prompt_cache_key).toBe('session-123')
  })

  it('includes tools and tool_choice when provided', () => {
    const tools: ToolDefinition[] = [
      { name: 'echo', description: 'd', inputSchema: { type: 'object', properties: {} } },
    ]
    const body = bodyFrom(request({ tools, toolChoice: { type: 'auto' } }))
    expect(body.tools?.[0]?.function.name).toBe('echo')
    expect(body.tool_choice).toBe('auto')
  })

  it('maps assistant tool-call content to tool_calls', () => {
    const msg = messageAssistant('thinking...')
    msg.content.push({ type: 'tool-call', id: 't1', name: 'echo', input: { x: 1 } })
    const body = bodyFrom(request({ messages: [messageUser('hi'), msg] }))
    const assistant = body.messages.find((m) => m.role === 'assistant')
    expect(assistant?.tool_calls?.[0]?.function.name).toBe('echo')
    expect(assistant?.tool_calls?.[0]?.function.arguments).toBe('{"x":1}')
  })

  it('maps tool-result message to tool role', () => {
    const toolMsg: Message = {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: 't1',
          name: 'echo',
          result: { type: 'text', value: 'done' },
        },
      ],
    }
    const body = bodyFrom(request({ messages: [messageUser('hi'), toolMsg] }))
    const tool = body.messages.find((m) => m.role === 'tool')
    expect(tool?.tool_call_id).toBe('t1')
    expect(tool?.content).toBe('done')
  })

  it('maps a tool-result with an image part to a tool content array', () => {
    const toolMsg: Message = {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: 't1',
          name: 'read',
          result: { type: 'text', value: 'image below' },
        },
        { type: 'image', mediaType: 'image/png', data: 'QUJD' },
      ],
    }
    const body = bodyFrom(request({ messages: [messageUser('hi'), toolMsg] }))
    const tool = body.messages.find((m) => m.role === 'tool')
    expect(tool?.tool_call_id).toBe('t1')
    expect(tool?.content).toEqual([
      { type: 'text', text: 'image below' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
    ])
  })

  it('maps user image parts to image_url data URLs (base64 data must reach the provider)', () => {
    const imageMsg: Message = {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image', mediaType: 'image/png', data: 'QUJD' },
      ] as Message['content'],
    }
    const body = bodyFrom(request({ messages: [imageMsg] }))
    const user = body.messages.find((m) => m.role === 'user')
    expect(Array.isArray(user?.content)).toBe(true)
    const parts = user?.content as Array<{ type: string; image_url?: { url: string } }>
    expect(parts[0]).toEqual({ type: 'text', text: 'look' })
    expect(parts[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,QUJD' },
    })
  })

  it('applies generation options', () => {
    const body = bodyFrom(request({ generation: { maxTokens: 100, temperature: 0.5 } }))
    expect(body.max_tokens).toBe(100)
    expect(body.temperature).toBe(0.5)
  })

  it('sends reasoning_effort or enable_thinking according to reasoningParam', () => {
    const effort = bodyFrom(request({ generation: { reasoningEffort: 'low' } }))
    expect(effort.reasoning_effort).toBe('low')
    expect('enable_thinking' in effort).toBe(false)

    const enabled = bodyFrom(
      request({ generation: { reasoningEffort: 'medium', reasoningParam: 'enable_thinking' } }),
    )
    expect(enabled.enable_thinking).toBe(true)
    expect('reasoning_effort' in enabled).toBe(false)

    const disabled = bodyFrom(
      request({ generation: { reasoningEffort: 'low', reasoningParam: 'enable_thinking' } }),
    )
    expect(disabled.enable_thinking).toBe(false)

    const none = bodyFrom(
      request({ generation: { reasoningEffort: 'high', reasoningParam: 'none' } }),
    )
    expect('reasoning_effort' in none).toBe(false)
    expect('enable_thinking' in none).toBe(false)

    const plain = bodyFrom(request())
    expect('reasoning_effort' in plain).toBe(false)
    expect('enable_thinking' in plain).toBe(false)
  })
})

describe('openai-compat compat settings', () => {
  it('uses max_completion_tokens when compat.maxTokensField requests it', () => {
    const body = bodyFrom(request({ generation: { maxTokens: 321 } }), {
      compat: { maxTokensField: 'max_completion_tokens' },
    })
    expect(body.max_completion_tokens).toBe(321)
    expect('max_tokens' in body).toBe(false)

    const legacy = bodyFrom(request({ generation: { maxTokens: 321 } }), {
      compat: { maxTokensField: 'max_tokens' },
    })
    expect(legacy.max_tokens).toBe(321)
    expect('max_completion_tokens' in legacy).toBe(false)
  })

  it('merges extraBody and lets it override generated fields', () => {
    const body = bodyFrom(request({ generation: { maxTokens: 100 } }), {
      compat: {
        extraBody: { store: false, max_tokens: 777, custom_flag: { enabled: true } },
      },
    })
    expect(body.max_tokens).toBe(777)
    expect(body.store).toBe(false)
    expect(body.custom_flag).toEqual({ enabled: true })
  })

  it('compat.reasoningParam overrides request reasoningParam including none', () => {
    const disabled = bodyFrom(
      request({ generation: { reasoningEffort: 'high', reasoningParam: 'reasoning_effort' } }),
      { compat: { reasoningParam: 'none' } },
    )
    expect('reasoning_effort' in disabled).toBe(false)
    expect('enable_thinking' in disabled).toBe(false)

    const thinking = bodyFrom(
      request({ generation: { reasoningEffort: 'medium', reasoningParam: 'reasoning_effort' } }),
      { compat: { reasoningParam: 'enable_thinking' } },
    )
    expect(thinking.enable_thinking).toBe(true)
    expect('reasoning_effort' in thinking).toBe(false)
  })

  it('maps system messages to developer role when supportsDeveloperRole is true', () => {
    const mapped = bodyFrom(request(), { compat: { supportsDeveloperRole: true } })
    expect(mapped.messages[0]?.role).toBe('developer')
    const normal = bodyFrom(request(), { compat: { supportsDeveloperRole: false } })
    expect(normal.messages[0]?.role).toBe('system')
  })
})

describe('openai-compat step', () => {
  it('emits text deltas then finish', () => {
    let state = initialStepState()
    const allEvents: ReturnType<typeof step>['events'][number][] = []
    let res = step(state, { choices: [{ delta: { content: 'hel' } }] })
    state = res.state
    allEvents.push(...res.events)
    res = step(state, { choices: [{ delta: { content: 'lo' } }] })
    state = res.state
    allEvents.push(...res.events)
    res = step(state, {
      choices: [{ delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    })
    expect(res.done).toBe(true)
    const textDeltas = allEvents
      .filter((e) => e.type === 'text-delta')
      .map((e) => (e as { text: string }).text)
    expect(textDeltas.join('')).toBe('hello')
    const finish = res.events.find((e) => e.type === 'finish')
    expect(finish && 'usage' in finish && finish.usage?.totalTokens).toBe(7)
  })

  it('ignores chunks after finalization (no duplicate finish / phantom text)', () => {
    let state = initialStepState()
    const res1 = step(state, {
      choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    })
    expect(res1.done).toBe(true)
    state = res1.state

    const res2 = step(state, {
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    })
    expect(res2.events).toHaveLength(0)
    expect(res2.done).toBe(true)

    const res3 = step(res2.state, { choices: [{ delta: { content: 'trailing' } }] })
    expect(res3.events).toHaveLength(0)
    expect(res3.done).toBe(true)
  })

  it('maps reasoning_content to reasoning deltas (DeepSeek)', () => {
    const res = step(initialStepState(), {
      choices: [{ delta: { reasoning_content: 'think' } }],
    })
    expect(res.events.some((e) => e.type === 'reasoning-delta')).toBe(true)
  })

  it('accumulates streaming tool calls and finalizes them', () => {
    let state = initialStepState()
    let res = step(state, {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id: 't1', function: { name: 'echo', arguments: '{"x":' } }],
          },
        },
      ],
    })
    state = res.state
    res = step(state, {
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] } }],
    })
    state = res.state
    res = step(state, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
    const toolCall = res.events.find((e) => e.type === 'tool-call')
    expect(toolCall && 'input' in toolCall && toolCall.input).toEqual({ x: 1 })
  })

  it('does not finalize on empty-string finish_reason (sensenova/streaming)', () => {
    let state = initialStepState()
    const allEvents: ReturnType<typeof step>['events'][number][] = []

    let res = step(state, {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id: 't1', function: { name: 'read', arguments: '' } }],
          },
          finish_reason: '',
        },
      ],
    })
    state = res.state
    allEvents.push(...res.events)

    res = step(state, {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id: '', function: { name: '', arguments: '{"path":' } }],
          },
          finish_reason: '',
        },
      ],
    })
    state = res.state
    allEvents.push(...res.events)

    res = step(state, {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, id: '', function: { name: '', arguments: '"pkg"}' } }],
          },
          finish_reason: '',
        },
      ],
    })
    state = res.state
    allEvents.push(...res.events)

    res = step(state, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
    allEvents.push(...res.events)

    const toolCalls = allEvents.filter((e) => e.type === 'tool-call')
    expect(toolCalls).toHaveLength(1)
    expect(toolCalls[0] && 'input' in toolCalls[0] && toolCalls[0].input).toEqual({
      path: 'pkg',
    })
    expect(allEvents.some((e) => e.type === 'tool-input-delta')).toBe(true)
  })

  it('maps finish reasons', () => {
    expect(mapFinishReason('stop')).toBe('stop')
    expect(mapFinishReason('tool_calls')).toBe('tool-calls')
    expect(mapFinishReason('length')).toBe('length')
    expect(mapFinishReason('content_filter')).toBe('content-filter')
    expect(mapFinishReason(undefined)).toBe('unknown')
  })
})

describe('openai-compat parseChunk + route', () => {
  it('parses valid JSON', () => {
    const chunk = parseChunk('openai-chat', '{"choices":[]}')
    expect(chunk.choices).toEqual([])
  })

  it('throws InvalidProviderOutput on bad JSON', () => {
    try {
      parseChunk('openai-chat', '{bad')
      throw new Error('should not reach')
    } catch (e) {
      expect(isLLMError(e)).toBe(true)
    }
  })

  it('builds a route config', () => {
    const route = openAICompatRoute({
      id: 'deepseek',
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com',
      apiKey: 'sk-x',
    })
    expect(route.path).toBe('/v1/chat/completions')
    expect(route.auth).toEqual({ type: 'bearer', apiKey: 'sk-x' })
  })
})
