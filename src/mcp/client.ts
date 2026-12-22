import { createPendingRequests } from '../shared/jsonrpc-pending.js'
import type { MCPTransport } from './transport.js'
import type { JSONRPCNotification, JSONRPCRequest, MCPIncoming } from './types.js'

type MCPClient = {
  request: (method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>
  notify: (method: string, params?: unknown) => void
  close: () => void
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

type MCPClientOptions = {
  onToolsChanged?: () => void
}

function createMCPClient(transport: MCPTransport, opts: MCPClientOptions = {}): MCPClient {
  let nextId = 1
  const requests = createPendingRequests('MCP')
  let disposed = false

  transport.onMessage((msg: MCPIncoming) => {
    if (!('id' in msg)) {
      if ('method' in msg && msg.method === 'notifications/tools/list_changed') {
        opts.onToolsChanged?.()
      }
      return
    }
    requests.settle(msg.id, (p) => {
      if (msg.error) {
        p.reject(
          new Error(
            `MCP ${msg.error.message} (code ${msg.error.code}${msg.error.data ? `, data: ${JSON.stringify(msg.error.data)}` : ''})`,
          ),
        )
      } else {
        p.resolve(msg.result)
      }
    })
  })
  transport.onClose(() => {
    disposed = true
    requests.failAll('MCP transport closed')
  })

  return {
    request(method, params, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
      if (disposed) return Promise.reject(new Error('MCP client disposed'))
      const id = nextId
      nextId += 1
      const msg: JSONRPCRequest = {
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      }
      return new Promise((resolve, reject) => {
        requests.add(id, { resolve, reject }, { timeoutMs, name: method })
        transport.send(msg)
      })
    },
    notify(method, params) {
      if (disposed) return
      const msg: JSONRPCNotification = {
        jsonrpc: '2.0',
        method,
        ...(params !== undefined ? { params } : {}),
      }
      transport.send(msg)
    },
    close() {
      if (disposed) return
      disposed = true
      requests.failAll('MCP client closed')
      transport.close()
    },
  }
}

export type { MCPClient, MCPClientOptions }
export { createMCPClient, DEFAULT_REQUEST_TIMEOUT_MS }
