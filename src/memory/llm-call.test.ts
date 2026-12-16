import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../core/config.js'
import { createRegistry } from '../llm/registry.js'
import type { StreamChunk } from '../shared/types/llm.js'
import { callToolRequired } from './llm-call.js'

const { chatStreamMock } = vi.hoisted(() => ({ chatStreamMock: vi.fn() }))
vi.mock('../llm/provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llm/provider.js')>()),
  chatStream: chatStreamMock,
}))

afterEach(() => {
  chatStreamMock.mockReset()
})

async function* streamOf(chunks: StreamChunk[]): AsyncGenerator<StreamChunk> {
  yield* chunks
}

const TOOL = {
  name: 'record',
  description: 'Record the result',
  parameters: { type: 'object', properties: {} },
} as const

function baseOpts() {
  return {
    registry: createRegistry(),
    config: DEFAULT_CONFIG,
    system: 'sys',
    input: 'in',
    tool: TOOL,
    maxTokens: 16,
  }
}

describe('callToolRequired — 侧调用记账', () => {
  it('把 usage chunk 报给 onUsage（chunk 未标注回退目标时归请求路由）', async () => {
    chatStreamMock.mockReturnValue(
      streamOf([
        { _tag: 'tool_call_start', id: 't1', name: 'record' },
        { _tag: 'tool_call_end', id: 't1', argumentsFinal: '{"ok":true}' },
        { _tag: 'usage', inputTokens: 10, outputTokens: 5, cacheRead: 3 },
        { _tag: 'done', finishReason: 'tool-calls' },
      ]),
    )
    const onUsage = vi.fn()
    const result = await callToolRequired({ ...baseOpts(), onUsage })
    expect(result.toolCalls).toEqual([{ name: 'record', arguments: { ok: true } }])
    expect(onUsage).toHaveBeenCalledWith({
      provider: DEFAULT_CONFIG.defaultProvider,
      model: DEFAULT_CONFIG.defaultModel,
      inputTokens: 10,
      outputTokens: 5,
      cacheRead: 3,
    })
  })

  it('usage chunk 自带回退目标路由时归属该目标（请求路由只是首选，未必实际服务）', async () => {
    chatStreamMock.mockReturnValue(
      streamOf([
        { _tag: 'usage', inputTokens: 10, outputTokens: 5, provider: 'backup', model: 'small' },
        { _tag: 'done' },
      ]),
    )
    const onUsage = vi.fn()
    await callToolRequired({ ...baseOpts(), onUsage })
    expect(onUsage).toHaveBeenCalledWith({
      provider: 'backup',
      model: 'small',
      inputTokens: 10,
      outputTokens: 5,
    })
  })

  it('无 usage chunk 时不报（不写 0 用量的假账）', async () => {
    chatStreamMock.mockReturnValue(
      streamOf([
        { _tag: 'tool_call_start', id: 't1', name: 'record' },
        { _tag: 'tool_call_end', id: 't1' },
        { _tag: 'done' },
      ]),
    )
    const onUsage = vi.fn()
    await callToolRequired({ ...baseOpts(), onUsage })
    expect(onUsage).not.toHaveBeenCalled()
  })

  it('error chunk 仍然直接抛错（管线无静默降级）', async () => {
    chatStreamMock.mockReturnValue(
      streamOf([{ _tag: 'error', error: { message: 'provider down' } }]),
    )
    await expect(callToolRequired(baseOpts())).rejects.toThrow('provider down')
  })
})
