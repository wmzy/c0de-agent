import type { JSONSchema } from '../shared/types/base.js'
import type { MCPServerConfig } from '../shared/types/config.js'

type JSONRPCRequest = {
  jsonrpc: '2.0'
  id: number
  method: string
  params?: unknown
}

type JSONRPCNotification = {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

type JSONRPCResponse = {
  jsonrpc: '2.0'
  id: number
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

type MCPIncoming = JSONRPCResponse | JSONRPCNotification

type MCPTool = {
  name: string
  description?: string
  inputSchema: JSONSchema
  annotations?: { readOnlyHint?: boolean; [key: string]: unknown }
}

type MCPCallResult = {
  content: Array<{ type: string; [key: string]: unknown }>
  isError?: boolean
}

type MCPSession = {
  name: string
  config: MCPServerConfig
  tools: MCPTool[]
  request: (method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>
  close: () => void
  isDirty?: () => boolean
  refreshTools?: () => Promise<MCPTool[]>
  registeredTools?: string[]
}

export type {
  JSONRPCNotification,
  JSONRPCRequest,
  JSONRPCResponse,
  MCPCallResult,
  MCPIncoming,
  MCPSession,
  MCPTool,
}
