import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { createHttpTransport, createStdioTransport, parseSSEStream } from './transport.js'
import type { MCPIncoming } from './types.js'

function makeFakeChild() {
  const stdin = Object.assign(new EventEmitter(), { destroyed: false, write: vi.fn() })
  const stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  const stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  let killed = false
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    killed: false,
    kill() {
      killed = true
      stdout.emit('close')
    },
    unref: vi.fn(),
  }) as unknown as ChildProcessWithoutNullStreams
  return {
    child,
    stdin,
    stdout,
    stderr,
    isKilled: () => killed,
  }
}

describe('createStdioTransport', () => {
  it('parses newline-delimited JSON across chunks and handles 粘包', () => {
    const { child, stdout } = makeFakeChild()
    const transport = createStdioTransport('node', ['x'], () => child)
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))

    stdout.emit('data', '{"jsonrpc":"2.0","method":"a"}\n{"jsonrpc":')
    stdout.emit('data', '"2.0","method":"b"}\n')
    stdout.emit('data', 'some log line\n')

    expect(got).toHaveLength(2)
    expect(got[0]).toMatchObject({ jsonrpc: '2.0', method: 'a' })
    expect(got[1]).toMatchObject({ jsonrpc: '2.0', method: 'b' })
  })

  it('writes JSON + newline to stdin and kills child on close', () => {
    const { child, stdin, isKilled } = makeFakeChild()
    const transport = createStdioTransport('node', ['x'], () => child)
    transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(stdin.write).toHaveBeenCalledWith('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
    transport.close()
    expect(isKilled()).toBe(true)
  })

  it('unrefs the child so the parent process can exit', () => {
    const { child } = makeFakeChild()
    createStdioTransport('node', [], () => child)
    expect(child.unref).toHaveBeenCalled()
  })

  it('merges configured env over the parent environment when spawning stdio', () => {
    const { child } = makeFakeChild()
    const spawnFn = vi.fn(() => child)
    createStdioTransport('node', ['x'], spawnFn, { env: { MCP_TOKEN: 'secret' } })
    expect(spawnFn).toHaveBeenCalledTimes(1)
    const options = (spawnFn.mock.calls[0] as unknown[])[2] as { env?: NodeJS.ProcessEnv }
    expect(options?.env?.MCP_TOKEN).toBe('secret')
    expect(options?.env?.PATH).toBe(process.env.PATH)
  })

  it('survives EPIPE when writing to a child whose stdin was closed', async () => {
    const script =
      'const fs=require("fs");fs.closeSync(0);process.stdout.write("READY\\n");setInterval(()=>{},1000)'
    const transport = createStdioTransport(process.execPath, ['-e', script])
    await new Promise((r) => setTimeout(r, 300))
    transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    await new Promise((r) => setTimeout(r, 200))
    transport.close()
  })

  it('drops an overlong line instead of buffering unboundedly', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { child, stdout } = makeFakeChild()
      const transport = createStdioTransport('node', ['x'], () => child)
      const got: MCPIncoming[] = []
      transport.onMessage((m) => got.push(m))

      stdout.emit('data', `${'x'.repeat(32 * 1024 * 1024 + 1)}`)
      stdout.emit('data', '{"jsonrpc":"2.0","method":"after"}\n')
      expect(got).toHaveLength(1)
      expect(got[0]).toMatchObject({ jsonrpc: '2.0', method: 'after' })
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

describe('createHttpTransport', () => {
  it('posts JSON and routes the JSON response to handlers', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 7, result: { ok: true } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const transport = createHttpTransport('http://x/mcp', { fetchFn })
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))
    transport.send({ jsonrpc: '2.0', id: 7, method: 'ping' })
    await vi.waitFor(() => expect(got).toHaveLength(1))
    expect(got[0]).toMatchObject({ id: 7, result: { ok: true } })
  })

  it('emits an error response when the server returns a non-ok status', async () => {
    const fetchFn = vi.fn(async () => new Response('nope', { status: 404 }))
    const transport = createHttpTransport('http://x/mcp', { fetchFn })
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))
    transport.send({ jsonrpc: '2.0', id: 3, method: 'ping' })
    await vi.waitFor(() => expect(got).toHaveLength(1))
    expect(got[0]).toMatchObject({ id: 3, error: { code: -32000 } })
  })

  it('parses streamable SSE responses, including split events', async () => {
    const fetchFn = vi.fn(async (_input: string, init: RequestInit) => {
      const id = (JSON.parse(String(init.body)) as { id: number }).id
      const result = id === 1 ? '{"a":1}' : '{"b":2}'
      return sseResponse([`data: {"jsonrpc":"2.0","id":${id},"resul`, `t":${result}}\n\n`])
    })
    const transport = createHttpTransport('http://x/mcp', { sse: true, fetchFn })
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))
    transport.send({ jsonrpc: '2.0', id: 1, method: 'a' })
    transport.send({ jsonrpc: '2.0', id: 2, method: 'b' })
    await vi.waitFor(() => expect(got).toHaveLength(2))
    expect(got[0]).toMatchObject({ id: 1, result: { a: 1 } })
    expect(got[1]).toMatchObject({ id: 2, result: { b: 2 } })
    expect(fetchFn.mock.calls[0]?.[1]?.headers).toMatchObject({
      accept: 'text/event-stream',
    })
  })

  it('sends configured headers alongside JSON-RPC headers', async () => {
    const fetchFn = vi.fn(
      async (_input: string, _init: RequestInit) =>
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const transport = createHttpTransport('http://x/mcp', {
      fetchFn,
      headers: { Authorization: 'Bearer secret', 'X-Trace': 'abc' },
    })
    transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled())
    const headers = (fetchFn.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBe('Bearer secret')
    expect(headers['X-Trace']).toBe('abc')
    expect(headers['content-type']).toBe('application/json')
  })

  it('times out a hung HTTP request and reports the timeout', async () => {
    vi.useFakeTimers()
    const fetchFn = vi.fn(
      (_input: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    const transport = createHttpTransport('http://x/mcp', { fetchFn, timeoutMs: 100 })
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))
    transport.send({ jsonrpc: '2.0', id: 7, method: 'ping' })
    await vi.advanceTimersByTimeAsync(100)
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({
      id: 7,
      error: { message: expect.stringContaining('timed out after 100ms') },
    })
    vi.useRealTimers()
  })

  it('emits an error response when the request itself fails', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    const transport = createHttpTransport('http://x/mcp', { fetchFn })
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))
    transport.send({ jsonrpc: '2.0', id: 5, method: 'ping' })
    await vi.waitFor(() => expect(got).toHaveLength(1))
    expect(got[0]).toMatchObject({ id: 5, error: { message: 'ECONNREFUSED' } })
  })

  it('emits an error response when the SSE stream errors before any response', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('connection reset'))
      },
    })
    const fetchFn = vi.fn(
      async () =>
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
    const transport = createHttpTransport('http://x/mcp', { sse: true, fetchFn })
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))
    transport.send({ jsonrpc: '2.0', id: 9, method: 'tools/call' })
    await vi.waitFor(() => expect(got).toHaveLength(1))
    expect(got[0]).toMatchObject({
      id: 9,
      error: { code: -32000, message: 'MCP stream ended before response' },
    })
  })

  it('does not emit an error response when close() aborts the stream', async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
      },
    })
    const fetchFn = vi.fn(
      async () =>
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
    const transport = createHttpTransport('http://x/mcp', { sse: true, fetchFn })
    const got: MCPIncoming[] = []
    transport.onMessage((m) => got.push(m))
    transport.send({ jsonrpc: '2.0', id: 11, method: 'ping' })
    transport.close()
    streamController?.error(new Error('aborted'))
    await new Promise((r) => setTimeout(r, 50))
    expect(got).toHaveLength(0)
  })
})

describe('parseSSEStream', () => {
  it('emits data payloads as events arrive', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: message\ndata: {"x":1}\n\n'))
        controller.enqueue(encoder.encode('data: {"x":2}\n\n'))
        controller.close()
      },
    })
    const events: string[] = []
    await parseSSEStream(
      body,
      (d) => events.push(d),
      () => false,
    )
    expect(events).toEqual(['{"x":1}', '{"x":2}'])
  })

  it('joins multi-line data fields of one event into a single payload', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"x":\ndata: 1}\n\n'))
        controller.close()
      },
    })
    const events: string[] = []
    await parseSSEStream(
      body,
      (d) => events.push(d),
      () => false,
    )
    expect(events).toEqual(['{"x":\n1}'])
  })

  it('emits CRLF-framed events (spec 允许 CRLF 行结束)', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"x":1}\r\n\r\n'))
        controller.enqueue(encoder.encode('data: {"x":2}\r\n\r\n'))
        controller.close()
      },
    })
    const events: string[] = []
    await parseSSEStream(
      body,
      (d) => events.push(d),
      () => false,
    )
    expect(events).toEqual(['{"x":1}', '{"x":2}'])
  })

  it('reports whether it ended abnormally', async () => {
    const encoder = new TextEncoder()
    const ok = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"x":1}\n\n'))
        controller.close()
      },
    })
    await expect(
      parseSSEStream(
        ok,
        () => {},
        () => false,
      ),
    ).resolves.toBe(false)

    const stopped = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"x":1}\n\n'))
        controller.close()
      },
    })
    await expect(
      parseSSEStream(
        stopped,
        () => {},
        () => true,
      ),
    ).resolves.toBe(false)

    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('reset'))
      },
    })
    await expect(
      parseSSEStream(
        broken,
        () => {},
        () => false,
      ),
    ).resolves.toBe(true)
  })

  it('emits CRLF events split across chunk boundaries', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"x":1}\r'))
        controller.enqueue(encoder.encode('\n\r\n'))
        controller.close()
      },
    })
    const events: string[] = []
    await parseSSEStream(
      body,
      (d) => events.push(d),
      () => false,
    )
    expect(events).toEqual(['{"x":1}'])
  })

  it('emits a final event that has no trailing blank line (stream close flush)', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"x":1}\n\n'))
        controller.enqueue(encoder.encode('data: {"x":2}'))
        controller.close()
      },
    })
    const events: string[] = []
    await parseSSEStream(
      body,
      (d) => events.push(d),
      () => false,
    )
    expect(events).toEqual(['{"x":1}', '{"x":2}'])
  })
})
