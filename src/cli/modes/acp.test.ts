import { describe, expect, it } from 'vitest'
import {
  formatACPError,
  formatACPEvent,
  formatACPResponse,
  parseACPRequest,
  parseACPResponse,
  runAcpLoop,
} from './acp.js'

describe('parseACPRequest', () => {
  it('parses valid request', () => {
    const line = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'chat',
      params: { message: 'hi' },
    })
    const req = parseACPRequest(line)
    expect(req?.method).toBe('chat')
    expect(req?.id).toBe(1)
  })

  it('returns null on invalid json', () => {
    expect(parseACPRequest('not json')).toBeNull()
  })

  it('returns null when missing method', () => {
    expect(parseACPRequest(JSON.stringify({ jsonrpc: '2.0', id: 1 }))).toBeNull()
  })
})

describe('formatters', () => {
  it('formatACPResponse', () => {
    const line = formatACPResponse(1, { text: 'ok' })
    expect(JSON.parse(line)).toEqual({ jsonrpc: '2.0', id: 1, result: { text: 'ok' } })
  })

  it('formatACPError', () => {
    const line = formatACPError(1, -32601, 'no method')
    expect(JSON.parse(line)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32601, message: 'no method' },
    })
  })

  it('formatACPEvent (notification, no id)', () => {
    const line = formatACPEvent('event', { _tag: 'text_delta', text: 'x' })
    const parsed = JSON.parse(line)
    expect(parsed.id).toBeUndefined()
    expect(parsed.method).toBe('event')
  })
})

describe('runAcpLoop', () => {
  it('responds to session/create and echoes unknown method as error', async () => {
    const written: string[] = []
    async function* reader() {
      yield JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'session/create',
        params: { title: 't' },
      })
      yield JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'bogus', params: {} })
    }
    await runAcpLoop({
      reader: reader(),
      writer: (s) => written.push(s),
      handlers: {
        'session/create': async () => ({ sessionId: 's1' }),
      },
    })
    const responses = written.map((l) => JSON.parse(l))
    expect(responses[0].result.sessionId).toBe('s1')
    expect(responses[1].error).toBeDefined()
  })

  it('P2-4：chat 单飞后台执行——abort 请求不被阻塞，可中止在途 chat', async () => {
    const written: string[] = []
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    async function* reader() {
      yield JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'chat', params: { message: 'x' } })
      yield JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'abort', params: {} })
    }
    let aborted = false
    await runAcpLoop({
      reader: reader(),
      writer: (s) => written.push(s),
      handlers: {
        chat: async () => {
          await gate
          return { text: 'done' }
        },
        abort: async () => {
          aborted = true
          release?.()
          return { ok: true }
        },
      },
    })
    expect(aborted).toBe(true)
    const responses = written.map((l) => JSON.parse(l))
    const byId = new Map<number, { result?: unknown; error?: unknown }>(
      responses.map((r) => [r.id, r]),
    )
    expect(byId.get(2)?.result).toEqual({ ok: true })
    expect(byId.get(1)?.result).toEqual({ text: 'done' })
  })
})

describe('ACP responses and outgoing requests', () => {
  it('parses JSON-RPC responses and ignores requests', () => {
    expect(
      parseACPResponse(JSON.stringify({ jsonrpc: '2.0', id: 'acp-1', result: { ok: true } })),
    ).toEqual({ id: 'acp-1', result: { ok: true } })
    expect(
      parseACPResponse(
        JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -1, message: 'nope' } }),
      ),
    ).toEqual({ id: 2, error: { code: -1, message: 'nope' } })
    expect(parseACPResponse(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'x' }))).toBeNull()
    expect(parseACPResponse('bad')).toBeNull()
  })

  it('routes agent-to-client requests and resolves their responses', async () => {
    const written: string[] = []
    async function* reader() {
      yield JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'session/prompt',
        params: { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] },
      })
      await new Promise((resolve) => setTimeout(resolve, 10))
      yield JSON.stringify({
        jsonrpc: '2.0',
        id: 'acp-1',
        result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
      })
    }
    await runAcpLoop({
      reader: reader(),
      writer: (s) => written.push(s),
      handlers: {
        'session/prompt': async (_params, ctx) => {
          const answer = await ctx?.request('session/request_permission', { sessionId: 's1' })
          return { stopReason: 'end_turn', answer: answer as Record<string, unknown> }
        },
      },
    })
    const messages = written.map((line) => JSON.parse(line) as Record<string, unknown>)
    const outgoing = messages.find((m) => m.id === 'acp-1')
    expect(outgoing?.method).toBe('session/request_permission')
    const response = messages.find((m) => m.id === 1)
    expect(response?.result).toEqual({
      stopReason: 'end_turn',
      answer: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    })
  })

  it('rejects pending outgoing request on timeout', async () => {
    const written: string[] = []
    async function* reader() {
      yield JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'session/prompt',
        params: {},
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    await runAcpLoop({
      reader: reader(),
      writer: (s) => written.push(s),
      handlers: {
        'session/prompt': async (_params, ctx) => {
          await ctx?.request('session/request_permission', {}, { timeoutMs: 5 })
          return {}
        },
      },
    })
    const response = written
      .map((line) => JSON.parse(line) as { id?: unknown; error?: { message: string } })
      .find((m) => m.id === 1)
    expect(response?.error?.message).toContain('timed out')
  })
})
