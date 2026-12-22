import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { wrapChildProcess } from '../shared/utils/child-process.js'
import { sseDataPayloads } from '../shared/utils/sse.js'
import { errorMessage } from '../shared/utils/string.js'
import type { JSONRPCNotification, JSONRPCRequest, JSONRPCResponse, MCPIncoming } from './types.js'

type MCPTransport = {
  send: (msg: JSONRPCRequest | JSONRPCNotification) => void
  onMessage: (handler: (msg: MCPIncoming) => void) => void
  onClose: (handler: () => void) => void
  close: () => void
}

type SpawnFn = (
  command: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv },
) => ChildProcessWithoutNullStreams

type FetchFn = (input: string, init: RequestInit) => Promise<Response>

function errorResponse(
  msg: JSONRPCRequest | JSONRPCNotification,
  message: string,
): JSONRPCResponse {
  return {
    jsonrpc: '2.0',
    id: 'id' in msg ? msg.id : 0,
    error: { code: -32000, message },
  }
}

const MAX_LINE_CHARS = 32 * 1024 * 1024

function createStdioTransport(
  command: string,
  args: string[] = [],
  spawnFn: SpawnFn = spawn,
  opts: { env?: Record<string, string> } = {},
): MCPTransport {
  const child = spawnFn(command, args, {
    env: { ...process.env, ...(opts.env ?? {}) },
  })
  const io = wrapChildProcess(child, {
    childErrorLabel: '[mcp] stdio 子进程错误：',
    stdinErrorLabel: '[mcp] stdio 写入失败（服务器可能已退出）：',
    stderrLabel: '[mcp:stdio] ',
    unref: true,
  })
  const handlers: Array<(msg: MCPIncoming) => void> = []
  let buffer = ''

  io.onData((chunk: string) => {
    buffer += chunk
    const nl = buffer.indexOf('\n')
    if (buffer.length > MAX_LINE_CHARS && (nl === -1 || nl > MAX_LINE_CHARS)) {
      const drop = nl === -1 ? buffer.length : nl + 1
      console.warn(`[mcp:stdio] 丢弃超长输出 ${drop} 字符（单行超过 ${MAX_LINE_CHARS} 上限）`)
      buffer = buffer.slice(drop)
    }
    const consume = (): void => {
      const idx = buffer.indexOf('\n')
      if (idx < 0) return
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line.length > 0) {
        let msg: MCPIncoming
        try {
          msg = JSON.parse(line) as MCPIncoming
        } catch {
          consume()
          return
        }
        for (const h of handlers) h(msg)
      }
      consume()
    }
    consume()
  })

  return {
    send(msg) {
      io.write(`${JSON.stringify(msg)}\n`)
    },
    onMessage(handler) {
      handlers.push(handler)
    },
    onClose(handler) {
      io.onClose(handler)
    },
    close() {
      io.close()
    },
  }
}

async function parseSSEStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (data: string) => void,
  shouldStop: () => boolean,
): Promise<boolean> {
  try {
    for await (const data of sseDataPayloads(body)) {
      onEvent(data)
      if (shouldStop()) break
    }
  } catch {
    return true
  }
  return false
}

function createHttpTransport(
  url: string,
  opts: {
    sse?: boolean
    fetchFn?: FetchFn
    headers?: Record<string, string>
    timeoutMs?: number
  } = {},
): MCPTransport {
  const fetchFn = opts.fetchFn ?? (fetch as FetchFn)
  const handlers: Array<(msg: MCPIncoming) => void> = []
  const closeHandlers: Array<() => void> = []
  const controller = new AbortController()
  const timeoutMs = opts.timeoutMs !== undefined && opts.timeoutMs > 0 ? opts.timeoutMs : undefined
  let closed = false

  const emit = (msg: MCPIncoming): void => {
    for (const h of handlers) h(msg)
  }

  const send = (msg: JSONRPCRequest | JSONRPCNotification): void => {
    void (async () => {
      const requestController = new AbortController()
      let timedOut = false
      const onCloseAbort = (): void => requestController.abort()
      if (controller.signal.aborted) requestController.abort()
      else controller.signal.addEventListener('abort', onCloseAbort, { once: true })
      const timer =
        timeoutMs !== undefined
          ? setTimeout(() => {
              if (closed) return
              timedOut = true
              requestController.abort()
            }, timeoutMs)
          : undefined
      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers: {
            ...(opts.headers ?? {}),
            'content-type': 'application/json',
            accept: opts.sse ? 'text/event-stream' : 'application/json, text/event-stream',
          },
          body: JSON.stringify(msg),
          signal: requestController.signal,
        })
        if (!res.ok) {
          emit(errorResponse(msg, `MCP HTTP ${res.status}: ${res.statusText}`))
          return
        }
        const contentType = res.headers.get('content-type') ?? ''
        if (contentType.includes('text/event-stream') && res.body) {
          let receivedResponse = false
          await parseSSEStream(
            res.body,
            (data) => {
              let parsed: MCPIncoming
              try {
                parsed = JSON.parse(data) as MCPIncoming
              } catch {
                return
              }
              if ('id' in parsed && 'id' in msg && parsed.id === msg.id) receivedResponse = true
              emit(parsed)
            },
            () => receivedResponse,
          )
          if (!receivedResponse && !closed) {
            emit(
              errorResponse(
                msg,
                timedOut
                  ? `MCP HTTP request timed out after ${timeoutMs}ms`
                  : 'MCP stream ended before response',
              ),
            )
          }
        } else {
          const parsed = (await res.json()) as MCPIncoming
          emit(parsed)
        }
      } catch (err) {
        if (closed) return
        emit(
          errorResponse(
            msg,
            timedOut ? `MCP HTTP request timed out after ${timeoutMs}ms` : errorMessage(err),
          ),
        )
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        controller.signal.removeEventListener('abort', onCloseAbort)
      }
    })()
  }

  return {
    send,
    onMessage(handler) {
      handlers.push(handler)
    },
    onClose(handler) {
      closeHandlers.push(handler)
    },
    close() {
      if (closed) return
      closed = true
      controller.abort()
      for (const h of closeHandlers) h()
    },
  }
}

function buildTransport(config: {
  transport: 'stdio' | 'sse' | 'http'
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
  timeoutMs?: number
}): MCPTransport {
  if (config.transport === 'stdio') {
    if (!config.command) throw new Error('stdio transport requires "command"')
    return createStdioTransport(config.command, config.args ?? [], spawn, {
      ...(config.env ? { env: config.env } : {}),
    })
  }
  if (!config.url) throw new Error(`${config.transport} transport requires "url"`)
  return createHttpTransport(config.url, {
    sse: config.transport === 'sse',
    ...(config.headers ? { headers: config.headers } : {}),
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
  })
}

export type { FetchFn, MCPTransport, SpawnFn }
export { buildTransport, createHttpTransport, createStdioTransport, parseSSEStream }
