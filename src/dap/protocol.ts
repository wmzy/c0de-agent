import { createPendingRequests } from '../shared/jsonrpc-pending.js'

type DAPTransport = {
  write: (chunk: string | Uint8Array) => void
  onData: (handler: (chunk: Uint8Array | string) => void) => void
  onClose: (handler: () => void) => void
  close: () => void
}

type DAPMessage = {
  seq: number
  type: 'request' | 'response' | 'event'
  command?: string
  event?: string
  arguments?: unknown
  success?: boolean
  message?: string
  body?: unknown
  request_seq?: number
}

type DAPClient = {
  request: (command: string, args?: unknown, timeoutMs?: number) => Promise<unknown>
  notify: (command: string, args?: unknown) => void
  on: (event: string, handler: (body: unknown) => void) => () => void
  dispose: () => void
}

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000

function encodeMessage(json: string): string {
  const len = Buffer.byteLength(json, 'utf8')
  return `Content-Length: ${len}\r\n\r\n${json}`
}

type Framer = {
  feed: (chunk: Uint8Array | string) => void
  onMessage: (handler: (json: string) => void) => void
}

const MAX_FRAME_BYTES = 64 * 1024 * 1024

function createFramer(): Framer {
  let buffer = Buffer.alloc(0)
  const handlers: ((json: string) => void)[] = []

  function tryParse(): void {
    if (buffer.length > MAX_FRAME_BYTES) {
      buffer = buffer.subarray(buffer.length - 4096)
    }
    const sep = buffer.indexOf('\r\n\r\n')
    if (sep === -1) return
    const header = buffer.subarray(0, sep).toString('utf8')
    const m = /Content-Length:\s*(\d+)/i.exec(header)
    if (!m) {
      buffer = buffer.subarray(sep + 4)
      if (buffer.length > 0) tryParse()
      return
    }
    const len = Number(m[1])
    if (!Number.isSafeInteger(len) || len < 0 || len > MAX_FRAME_BYTES) {
      buffer = buffer.subarray(sep + 4)
      if (buffer.length > 0) tryParse()
      return
    }
    const bodyStart = sep + 4
    if (buffer.length < bodyStart + len) return
    const body = buffer.subarray(bodyStart, bodyStart + len).toString('utf8')
    buffer = buffer.subarray(bodyStart + len)
    for (const h of handlers) h(body)
    if (buffer.length > 0) tryParse()
  }

  return {
    feed(chunk) {
      buffer =
        typeof chunk === 'string'
          ? Buffer.concat([buffer, Buffer.from(chunk, 'utf8')])
          : Buffer.concat([buffer, chunk])
      tryParse()
    },
    onMessage(handler) {
      handlers.push(handler)
    },
  }
}

function createDAPClient(transport: DAPTransport): DAPClient {
  let seq = 0
  const requests = createPendingRequests('DAP')
  const eventHandlers = new Map<string, Set<(body: unknown) => void>>()
  const framer = createFramer()
  let disposed = false

  framer.onMessage((json) => {
    let msg: DAPMessage
    try {
      msg = JSON.parse(json) as DAPMessage
    } catch {
      return
    }
    if (msg.type === 'response') {
      const requestSeq = msg.request_seq ?? -1
      requests.settle(requestSeq, (p) => {
        if (msg.success === false) {
          p.reject(new Error(msg.message || `DAP request ${requestSeq} failed`))
        } else {
          p.resolve(msg.body)
        }
      })
    } else if (msg.type === 'event') {
      const handlers = eventHandlers.get(msg.event ?? '')
      if (handlers) for (const h of handlers) h(msg.body)
    }
  })

  transport.onData((chunk) => framer.feed(chunk))
  transport.onClose(() => {
    disposed = true
    requests.failAll('DAP transport closed')
  })

  function send(msg: DAPMessage): void {
    transport.write(encodeMessage(JSON.stringify(msg)))
  }

  return {
    request(command, args, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
      if (disposed) return Promise.reject(new Error('DAP client disposed'))
      seq += 1
      const cur = seq
      return new Promise((resolve, reject) => {
        requests.add(cur, { resolve, reject }, { timeoutMs, name: command })
        send({ seq: cur, type: 'request', command, arguments: args })
      })
    },
    notify(command, args) {
      if (disposed) return
      seq += 1
      send({ seq, type: 'request', command, arguments: args })
    },
    on(event, handler) {
      let set = eventHandlers.get(event)
      if (!set) {
        set = new Set()
        eventHandlers.set(event, set)
      }
      set.add(handler)
      return () => {
        set?.delete(handler)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      transport.close()
      requests.failAll('DAP client disposed')
    },
  }
}

export type { DAPClient, DAPMessage, DAPTransport }
export { createDAPClient, createFramer, DEFAULT_REQUEST_TIMEOUT_MS, encodeMessage }
