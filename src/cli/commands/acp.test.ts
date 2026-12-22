import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { testConfig } from '../../core/test-utils.js'
import type { DB } from '../../db/client.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import type { ChatOptions, ProviderContext } from '../../llm/index.js'
import type { ChatRequest, StreamChunk } from '../../shared/types/llm.js'
import { buildAgentDeps } from '../deps.js'
import type { ACPHandler } from '../modes/acp.js'
import { createAcpHandlers, wrapPermissionChecker } from './acp.js'

let db: DB
beforeAll(async () => {
  db = await createTestDB()
})
afterAll(async () => {
  await db.close()
})
afterEach(async () => {
  await resetTestDB(db)
})

const config = testConfig()

async function* mockStream(
  _ctx: ProviderContext,
  _req: ChatRequest,
  _opts: ChatOptions,
): AsyncGenerator<StreamChunk> {
  yield { _tag: 'text', text: 'reply' }
  yield { _tag: 'done' }
}

async function invoke(
  handlers: Record<string, ACPHandler>,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const fn = handlers[method]
  if (!fn) throw new Error(`handler "${method}" not registered`)
  return fn(params)
}

describe('createAcpHandlers', () => {
  it('session/create returns a sessionId', async () => {
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    const handlers = createAcpHandlers(config, deps, { onEvent: () => {} })
    const res = await invoke(handlers, 'session/create', { title: 't' })
    expect(typeof res.sessionId).toBe('string')
  })

  it('chat streams events and returns final text', async () => {
    const events: { method: string; params: Record<string, unknown> }[] = []
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    const handlers = createAcpHandlers(config, deps, {
      onEvent: (method, params) => events.push({ method, params }),
    })
    const res = await invoke(handlers, 'chat', { message: 'hi' })
    expect(res.text).toBe('reply')
    expect(events.some((e) => e.method === 'event')).toBe(true)
  })

  it('P2-4：abort 真中止在途 chat（此前空操作，返回 ok 但 agent 继续烧 token）', async () => {
    const blockingStream = async function* (
      ctx: ProviderContext,
      _req: ChatRequest,
      _opts: ChatOptions,
    ): AsyncGenerator<StreamChunk> {
      yield { _tag: 'text', text: 'partial' }
      await new Promise<void>((resolve) => {
        if (ctx.signal?.aborted) {
          resolve()
          return
        }
        ctx.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    }
    const events: { method: string; params: Record<string, unknown> }[] = []
    const deps = await buildAgentDeps(config, {
      db,
      cwd: process.cwd(),
      chatStream: blockingStream,
    })
    const handlers = createAcpHandlers(config, deps, {
      onEvent: (method, params) => events.push({ method, params }),
    })
    const chatPromise = invoke(handlers, 'chat', { message: 'long task' })
    await vi.waitFor(() => {
      expect(events.some((e) => e.method === 'event')).toBe(true)
    })
    const res = await invoke(handlers, 'abort', {})
    expect(res.ok).toBe(true)
    await expect(chatPromise).rejects.toThrow('已中止')
  })

  it('session/list returns array', async () => {
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    const handlers = createAcpHandlers(config, deps, { onEvent: () => {} })
    await invoke(handlers, 'session/create', { title: 'a' })
    const res = await invoke(handlers, 'session/list', {})
    expect(Array.isArray(res.sessions)).toBe(true)
    expect((res.sessions as unknown[]).length).toBe(1)
  })
})

describe('ACP spec methods', () => {
  it('initialize negotiates protocol version and advertises capabilities', async () => {
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    const handlers = createAcpHandlers(config, deps, { onEvent: () => {} })
    const res = await invoke(handlers, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true } },
    })
    expect(res.protocolVersion).toBe(1)
    expect(res.agentCapabilities).toMatchObject({
      promptCapabilities: { image: true, embeddedContext: false },
    })
    expect((res.agentInfo as { name: string }).name).toBe('c0de-agent')
  })

  it('session/new + session/prompt stream session/update and return stopReason', async () => {
    const events: { method: string; params: Record<string, unknown> }[] = []
    const deps = await buildAgentDeps(config, { db, cwd: process.cwd(), chatStream: mockStream })
    const handlers = createAcpHandlers(config, deps, {
      onEvent: (method, params) => events.push({ method, params }),
    })
    const created = await invoke(handlers, 'session/new', { cwd: process.cwd(), mcpServers: [] })
    const sessionId = created.sessionId as string
    expect(typeof sessionId).toBe('string')
    const res = await invoke(handlers, 'session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'hi' }],
    })
    expect(res.stopReason).toBe('end_turn')
    const update = events.find((e) => e.method === 'session/update')
    expect(update?.params).toMatchObject({
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'reply' },
      },
    })
  })

  it('session/cancel aborts in-flight prompt with cancelled stopReason', async () => {
    const blockingStream = async function* (
      ctx: ProviderContext,
      _req: ChatRequest,
      _opts: ChatOptions,
    ): AsyncGenerator<StreamChunk> {
      yield { _tag: 'text', text: 'partial' }
      await new Promise<void>((resolve) => {
        if (ctx.signal?.aborted) {
          resolve()
          return
        }
        ctx.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    }
    const events: { method: string; params: Record<string, unknown> }[] = []
    const deps = await buildAgentDeps(config, {
      db,
      cwd: process.cwd(),
      chatStream: blockingStream,
    })
    const handlers = createAcpHandlers(config, deps, {
      onEvent: (method, params) => events.push({ method, params }),
    })
    const created = await invoke(handlers, 'session/new', { cwd: process.cwd() })
    const sessionId = created.sessionId as string
    const promptPromise = invoke(handlers, 'session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'long' }],
    })
    await vi.waitFor(() => expect(events.some((e) => e.method === 'session/update')).toBe(true))
    await invoke(handlers, 'session/cancel', { sessionId })
    await expect(promptPromise).resolves.toEqual({ stopReason: 'cancelled' })
  })

  it('signal shutdown aborts prompt and marks session lastRun interrupted', async () => {
    const { getSession } = await import('../../session/session.js')
    const blockingStream = async function* (
      ctx: ProviderContext,
      _req: ChatRequest,
      _opts: ChatOptions,
    ): AsyncGenerator<StreamChunk> {
      yield { _tag: 'text', text: 'partial' }
      await new Promise<void>((resolve) => {
        if (ctx.signal?.aborted) {
          resolve()
          return
        }
        ctx.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    }
    const shutdown = new AbortController()
    const deps = await buildAgentDeps(config, {
      db,
      cwd: process.cwd(),
      chatStream: blockingStream,
    })
    const handlers = createAcpHandlers(config, deps, {
      onEvent: () => {},
      signal: shutdown.signal,
    })
    const created = await invoke(handlers, 'session/new', { cwd: process.cwd() })
    const sessionId = created.sessionId as string
    const promptPromise = invoke(handlers, 'session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'long' }],
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    shutdown.abort()
    await expect(promptPromise).resolves.toEqual({ stopReason: 'cancelled' })
    await vi.waitFor(async () => {
      const session = await getSession(db, sessionId)
      const meta = (session?.metadata ?? {}) as { lastRun?: { status?: string } }
      expect(meta.lastRun?.status).toBe('interrupted')
    })
  })

  it('session/prompt bridges ask permission through session/request_permission', async () => {
    const tool = {
      name: 'write',
      description: 'w',
      parameters: { type: 'object' as const, properties: {} },
      permission: 'ask' as const,
      execute: async () => ({ _tag: 'success' as const, output: '' }),
    }
    const base = {
      check: async () => ({ _tag: 'ask' as const, reason: 'need confirm', toolCallId: 'tc1' }),
      confirm: () => {},
    }
    const request = vi.fn(async () => ({
      outcome: { outcome: 'selected', optionId: 'allow_once' },
    }))
    const checker = wrapPermissionChecker(
      base,
      's1',
      request as never,
      new AbortController().signal,
    )
    const result = await checker.check(
      tool,
      {},
      {
        cwd: '/',
        session: { id: 's1', cwd: '/' },
        abort: new AbortController().signal,
      },
    )
    expect(result).toEqual({ _tag: 'allow' })
    expect(request).toHaveBeenCalledWith(
      'session/request_permission',
      expect.objectContaining({
        sessionId: 's1',
        toolCall: expect.objectContaining({ toolCallId: 'tc1' }),
      }),
      expect.any(Object),
    )
    const rejectRequest = vi.fn(async () => ({
      outcome: { outcome: 'selected', optionId: 'reject_once' },
    }))
    const denyChecker = wrapPermissionChecker(
      base,
      's1',
      rejectRequest as never,
      new AbortController().signal,
    )
    const denied = await denyChecker.check(
      tool,
      {},
      {
        cwd: '/',
        session: { id: 's1', cwd: '/' },
        abort: new AbortController().signal,
      },
    )
    expect(denied._tag).toBe('deny')
  })
})
