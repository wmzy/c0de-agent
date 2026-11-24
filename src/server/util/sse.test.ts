import type { SSEStreamingApi } from 'hono/streaming'
import { describe, expect, it, vi } from 'vitest'
import { emitSseEvent } from './sse.js'

function fakeStream(writeSSE: (payload: unknown) => Promise<void>): SSEStreamingApi {
  return { writeSSE } as unknown as SSEStreamingApi
}

describe('emitSseEvent', () => {
  it('正常写入返回 true（事件名 + JSON 载荷）', async () => {
    const write = vi.fn(async () => {})
    const ok = await emitSseEvent(fakeStream(write), 'text_delta', {
      _tag: 'text_delta',
      text: 'x',
    })
    expect(ok).toBe(true)
    expect(write).toHaveBeenCalledWith({
      event: 'text_delta',
      data: JSON.stringify({ _tag: 'text_delta', text: 'x' }),
    })
  })

  it('客户端断开（writeSSE reject）返回 false 且不抛——run 必须继续', async () => {
    const write = vi.fn(async () => {
      throw new Error('aborted')
    })
    await expect(emitSseEvent(fakeStream(write), 'done', { _tag: 'done' })).resolves.toBe(false)
  })
})
