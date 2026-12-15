import type { SSEStreamingApi } from 'hono/streaming'
import { describe, expect, it, vi } from 'vitest'
import { emitSseEvent } from './sse.js'

function fakeStream(writeSSE: (payload: unknown) => Promise<void>): SSEStreamingApi {
  return { writeSSE } as unknown as SSEStreamingApi
}

describe('emitSseEvent', () => {
  it('写入事件名 + JSON 载荷，无返回值', async () => {
    const write = vi.fn(async () => {})
    await expect(
      emitSseEvent(fakeStream(write), 'text_delta', { _tag: 'text_delta', text: 'x' }),
    ).resolves.toBeUndefined()
    expect(write).toHaveBeenCalledWith({
      event: 'text_delta',
      data: JSON.stringify({ _tag: 'text_delta', text: 'x' }),
    })
  })

  it('writeSSE reject（客户端断开）被吞掉、不抛——run 必须继续', async () => {
    const write = vi.fn(async () => {
      throw new Error('aborted')
    })
    await expect(emitSseEvent(fakeStream(write), 'done', { _tag: 'done' })).resolves.toBeUndefined()
  })
})
