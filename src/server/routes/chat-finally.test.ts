import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { createRegistry } from '../../llm/registry.js'
import { createSession } from '../../session/session.js'
import type { StreamChunk } from '../../shared/types/llm.js'
import { createServerContext } from '../context.js'
import { createChatRoute } from './chat.js'

const mocks = vi.hoisted(() => ({
  writeSSE: vi.fn(async (_input: unknown) => {}),
}))

vi.mock('hono/streaming', () => ({
  streamSSE: async (
    _c: unknown,
    handler: (stream: {
      onAbort(cb: () => void): void
      writeSSE(input: unknown): Promise<void>
    }) => Promise<void>,
  ) => {
    const stream = { onAbort() {}, writeSSE: mocks.writeSSE }
    try {
      await handler(stream)
    } catch {}
    return new Response('ok', { status: 200 })
  },
}))

function mockChatStream(): AsyncGenerator<StreamChunk> {
  return (async function* (): AsyncGenerator<StreamChunk> {
    yield { _tag: 'text', text: 'Hello' }
    yield { _tag: 'done' }
  })()
}

let dbHandle: DB
beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
  mocks.writeSSE.mockReset()
  mocks.writeSSE.mockResolvedValue(undefined)
})

async function setup() {
  const db = dbHandle
  const session = await createSession(db, 'Test')
  const ctx = createServerContext({ db, llmRegistry: createRegistry(), chatStream: mockChatStream })
  const app = createChatRoute(ctx)
  return { app, ctx, sessionId: session.id }
}

describe('chat route finally — unregister 在 writeSSE reject 时仍执行', () => {
  it('客户端断开（writeSSE reject）时 agentManager.unregister 仍被调用且 run 已清除', async () => {
    mocks.writeSSE.mockRejectedValue(new Error('client disconnected'))

    const { app, ctx, sessionId } = await setup()
    const unregisterSpy = vi.spyOn(ctx.agentManager, 'unregister')

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'Hello' }),
    })
    expect(res.status).toBe(200)

    expect(unregisterSpy).toHaveBeenCalledTimes(1)
    expect(ctx.agentManager.get(sessionId)).toBeUndefined()
  })

  it('正常完成（writeSSE 不 reject）时 unregister 恰好调用一次', async () => {
    mocks.writeSSE.mockResolvedValue(undefined)

    const { app, ctx, sessionId } = await setup()
    const unregisterSpy = vi.spyOn(ctx.agentManager, 'unregister')

    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'Hello' }),
    })
    expect(res.status).toBe(200)

    expect(unregisterSpy).toHaveBeenCalledTimes(1)
    expect(ctx.agentManager.get(sessionId)).toBeUndefined()
  })
})
