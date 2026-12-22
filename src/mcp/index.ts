import type { Config, MCPServerConfig } from '../shared/types/config.js'
import type { ToolDef, ToolResult } from '../shared/types/tool.js'
import { errorMessage } from '../shared/utils/string.js'
import { registerTool } from '../tools/registry.js'
import type { ToolRegistry } from '../tools/types.js'
import { createMCPClient } from './client.js'
import { adaptMCPTool, callTool } from './tool-adapter.js'
import { buildTransport, type MCPTransport } from './transport.js'
import type { MCPSession, MCPTool } from './types.js'

const CONNECT_TIMEOUT_MS = 30_000

type ConnectOptions = {
  timeoutMs?: number
  transport?: MCPTransport
  createTransport?: (config: MCPServerConfig) => MCPTransport
}

async function connectMCPServer(
  config: MCPServerConfig,
  opts: ConnectOptions = {},
): Promise<MCPSession> {
  const transport = opts.transport ?? (opts.createTransport ?? buildTransport)(config)
  const client = createMCPClient(transport)
  try {
    const timeoutMs = opts.timeoutMs ?? CONNECT_TIMEOUT_MS
    await client.request(
      'initialize',
      {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'c0de-agent', version: '0.0.0' },
      },
      timeoutMs,
    )
    client.notify('notifications/initialized')
    const list = (await client.request('tools/list', undefined, timeoutMs)) as
      | { tools?: MCPTool[] }
      | undefined
    const tools = Array.isArray(list?.tools) ? list.tools : []
    return {
      name: config.name,
      config,
      tools,
      request: (method, params, t) => client.request(method, params, t),
      close: () => client.close(),
    }
  } catch (error) {
    client.close()
    throw error
  }
}

function discoverTools(session: MCPSession): ToolDef[] {
  return session.tools.map((t) => adaptMCPTool(session, t))
}

async function callMCPTool(session: MCPSession, name: string, args: unknown): Promise<ToolResult> {
  return callTool(session, name, args)
}

function disconnectMCPServer(session: MCPSession): void {
  session.close()
}

type RegisterResult = {
  sessions: MCPSession[]
  failures: string[]
}

type RegisterOptions = {
  timeoutMs?: number
  createTransport?: (config: MCPServerConfig) => MCPTransport
}

async function registerMCPServers(
  registry: ToolRegistry,
  servers: MCPServerConfig[],
  opts: RegisterOptions = {},
): Promise<RegisterResult> {
  const sessions: MCPSession[] = []
  const failures: string[] = []
  for (const server of servers) {
    try {
      const session = await connectMCPServer(server, opts)
      sessions.push(session)
      for (const def of discoverTools(session)) {
        registerTool(registry, def)
      }
      if (session.tools.length > 0) {
        console.info(
          `[mcp] 已连接 ${server.name}（${server.transport}），注册 ${session.tools.length} 个工具`,
        )
      }
    } catch (error) {
      const reason = errorMessage(error)
      failures.push(`${server.name}: ${reason}`)
      console.warn(`[mcp] 连接 ${server.name} 失败，跳过该服务器：${reason}`)
    }
  }
  return { sessions, failures }
}

function collectScopedMCPServers(
  scopes: { global?: Partial<Config>; project?: Partial<Config> },
  projectTrusted: boolean,
): MCPServerConfig[] {
  const out: MCPServerConfig[] = []
  const add = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const entry of list) {
      if (entry === null || typeof entry !== 'object') continue
      const e = entry as MCPServerConfig
      if (typeof e.name !== 'string' || typeof e.transport !== 'string') continue
      out.push(e)
    }
  }
  add(scopes.global?.mcpServers)
  if (projectTrusted) add(scopes.project?.mcpServers)
  return out
}

export type { ConnectOptions, RegisterOptions, RegisterResult }
export {
  CONNECT_TIMEOUT_MS,
  callMCPTool,
  collectScopedMCPServers,
  connectMCPServer,
  disconnectMCPServer,
  discoverTools,
  registerMCPServers,
}
