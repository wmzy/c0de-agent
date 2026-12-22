import { errorMessage } from '../../shared/utils/string.js'

type ACPRequest = {
  id: number | string | null
  method: string
  params: Record<string, unknown>
}

type ACPResponse = {
  id: number | string
  result?: unknown
  error?: { code?: number; message?: string }
}

type ACPSendRequestOptions = {
  timeoutMs?: number
  signal?: AbortSignal
}

type ACPHandlerContext = {
  request: (
    method: string,
    params?: Record<string, unknown>,
    opts?: ACPSendRequestOptions,
  ) => Promise<unknown>
}

type ACPHandler = (
  params: Record<string, unknown>,
  ctx?: ACPHandlerContext,
) => Promise<Record<string, unknown>>

type AcpLoopOptions = {
  reader: AsyncGenerator<string>
  writer: (line: string) => void
  handlers: Record<string, ACPHandler>
}

function parseACPRequest(line: string): ACPRequest | null {
  let obj: unknown
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  if (obj === null || typeof obj !== 'object') return null
  const o = obj as Record<string, unknown>
  if (typeof o.method !== 'string') return null
  return {
    id: (o.id ?? null) as number | string | null,
    method: o.method,
    params: (o.params ?? {}) as Record<string, unknown>,
  }
}

function parseACPResponse(line: string): ACPResponse | null {
  let obj: unknown
  try {
    obj = JSON.parse(line)
  } catch {
    return null
  }
  if (obj === null || typeof obj !== 'object') return null
  const o = obj as Record<string, unknown>
  if (typeof o.method === 'string') return null
  if (typeof o.id !== 'string' && typeof o.id !== 'number') return null
  if (!('result' in o) && !('error' in o)) return null
  return {
    id: o.id,
    ...('result' in o ? { result: o.result } : {}),
    ...('error' in o && o.error && typeof o.error === 'object'
      ? { error: o.error as { code?: number; message?: string } }
      : {}),
  }
}

function formatACPResponse(id: number | string | null, result: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result })
}

function formatACPError(id: number | string | null, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })
}

function formatACPEvent(method: string, params: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', method, params })
}

function formatACPRequest(
  id: number | string,
  method: string,
  params: Record<string, unknown>,
): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params })
}

const BACKGROUND_METHODS = new Set(['chat', 'session/prompt'])

type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
  signal?: AbortSignal
  onAbort?: () => void
}

async function runAcpLoop(opts: AcpLoopOptions): Promise<void> {
  let backgroundInFlight: Promise<void> | null = null
  const writer = opts.writer
  const pending = new Map<string, PendingRequest>()
  let nextRequestId = 1

  const cleanupPending = (id: string, entry: PendingRequest) => {
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort)
    pending.delete(id)
  }

  const sendRequest = (
    method: string,
    params: Record<string, unknown> = {},
    requestOpts: ACPSendRequestOptions = {},
  ): Promise<unknown> => {
    const id = `acp-${nextRequestId++}`
    const timeoutMs = requestOpts.timeoutMs ?? 60_000
    return new Promise((resolve, reject) => {
      if (requestOpts.signal?.aborted) {
        reject(new Error(`ACP client request aborted: ${method}`))
        return
      }
      const entry: PendingRequest = {
        resolve,
        reject,
        timer: null,
        ...(requestOpts.signal ? { signal: requestOpts.signal } : {}),
      }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          const current = pending.get(id)
          if (!current) return
          cleanupPending(id, current)
          reject(new Error(`ACP client request timed out: ${method}`))
        }, timeoutMs)
      }
      if (requestOpts.signal) {
        const onAbort = () => {
          const current = pending.get(id)
          if (!current) return
          cleanupPending(id, current)
          reject(new Error(`ACP client request aborted: ${method}`))
        }
        entry.onAbort = onAbort
        requestOpts.signal.addEventListener('abort', onAbort, { once: true })
      }
      pending.set(id, entry)
      writer(formatACPRequest(id, method, params))
    })
  }

  const handlerContext: ACPHandlerContext = { request: sendRequest }

  try {
    for await (const line of opts.reader) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const response = parseACPResponse(trimmed)
      if (response) {
        const entry = pending.get(String(response.id))
        if (!entry) continue
        cleanupPending(String(response.id), entry)
        if (response.error) {
          entry.reject(
            new Error(
              response.error.message ?? `ACP client request failed (${response.error.code})`,
            ),
          )
        } else {
          entry.resolve(response.result)
        }
        continue
      }
      const req = parseACPRequest(trimmed)
      if (!req) {
        writer(formatACPError(null, -32700, 'Parse error'))
        continue
      }
      const handler = opts.handlers[req.method]
      if (!handler) {
        if (req.id !== null)
          writer(formatACPError(req.id, -32601, `Method not found: ${req.method}`))
        continue
      }
      const respond = (result: Record<string, unknown>): void => {
        if (req.id !== null) writer(formatACPResponse(req.id, result))
      }
      const fail = (err: unknown): void => {
        if (req.id !== null) {
          writer(formatACPError(req.id, -32603, errorMessage(err)))
        }
      }
      if (BACKGROUND_METHODS.has(req.method)) {
        if (backgroundInFlight) {
          fail(new Error(`${req.method}: another request is already in progress (cancel it first)`))
          continue
        }
        backgroundInFlight = (async () => {
          try {
            respond(await handler(req.params, handlerContext))
          } catch (err) {
            fail(err)
          } finally {
            backgroundInFlight = null
          }
        })()
        void backgroundInFlight
        continue
      }
      try {
        respond(await handler(req.params, handlerContext))
      } catch (err) {
        fail(err)
      }
    }
  } finally {
    for (const [id, entry] of Array.from(pending.entries())) {
      cleanupPending(id, entry)
      entry.reject(new Error('ACP loop closed before client responded'))
    }
  }
  if (backgroundInFlight) await backgroundInFlight
}

export type {
  ACPHandler,
  ACPHandlerContext,
  ACPRequest,
  ACPResponse,
  ACPSendRequestOptions,
  AcpLoopOptions,
}
export {
  formatACPError,
  formatACPEvent,
  formatACPRequest,
  formatACPResponse,
  parseACPRequest,
  parseACPResponse,
  runAcpLoop,
}
