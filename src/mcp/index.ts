import { discoverProjectMCPFile } from '../core/discovery/mcp.js'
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
  let dirty = false
  const client = createMCPClient(transport, {
    onToolsChanged: () => {
      dirty = true
    },
  })
  try {
    const configuredTimeout = config.timeoutMs
    const timeoutMs =
      opts.timeoutMs ??
      (configuredTimeout !== undefined && configuredTimeout > 0
        ? configuredTimeout
        : CONNECT_TIMEOUT_MS)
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
    const session: MCPSession = {
      name: config.name,
      config,
      tools,
      request: (method, params, t) => client.request(method, params, t),
      close: () => client.close(),
      isDirty: () => dirty,
      refreshTools: async () => {
        const refreshed = (await client.request('tools/list', undefined, timeoutMs)) as
          | { tools?: MCPTool[] }
          | undefined
        const next = Array.isArray(refreshed?.tools) ? refreshed.tools : []
        session.tools = next
        dirty = false
        return next
      },
      registeredTools: [],
    }
    return session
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
  const active = servers.filter((server) => server.enabled !== false)
  const outcomes = await Promise.allSettled(active.map((server) => connectMCPServer(server, opts)))
  for (let i = 0; i < active.length; i++) {
    const server = active[i]
    const outcome = outcomes[i]
    if (!server || !outcome) continue
    if (outcome.status === 'rejected') {
      const reason = errorMessage(outcome.reason)
      failures.push(`${server.name}: ${reason}`)
      console.warn(`[mcp] 连接 ${server.name} 失败，跳过该服务器：${reason}`)
      continue
    }
    const session = outcome.value
    sessions.push(session)
    const defs = discoverTools(session)
    for (const def of defs) {
      registerTool(registry, def)
    }
    session.registeredTools = defs.map((d) => d.name)
    if (session.tools.length > 0) {
      console.info(
        `[mcp] 已连接 ${server.name}（${server.transport}），注册 ${session.tools.length} 个工具`,
      )
    }
  }
  return { sessions, failures }
}

async function refreshDirtyMCPSessions(
  registry: ToolRegistry,
  sessions: MCPSession[],
): Promise<void> {
  for (const session of sessions) {
    if (!session.isDirty?.() || !session.refreshTools) continue
    try {
      await session.refreshTools()
      for (const oldName of session.registeredTools ?? []) registry.tools.delete(oldName)
      const defs = discoverTools(session)
      for (const def of defs) registerTool(registry, def)
      session.registeredTools = defs.map((d) => d.name)
    } catch (error) {
      console.warn(`[mcp] 刷新 ${session.name} 工具列表失败：${errorMessage(error)}`)
    }
  }
}

function collectScopedMCPServers(
  scopes: { global?: Partial<Config>; project?: Partial<Config> },
  projectTrusted: boolean,
  opts: { cwd?: string } = {},
): MCPServerConfig[] {
  const out: MCPServerConfig[] = []
  const seen = new Set<string>()
  const add = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const entry of list) {
      if (entry === null || typeof entry !== 'object') continue
      const e = entry as MCPServerConfig
      if (typeof e.name !== 'string' || typeof e.transport !== 'string') continue
      if (e.enabled === false) continue
      out.push(e)
      seen.add(e.name)
    }
  }
  add(scopes.global?.mcpServers)
  if (projectTrusted) add(scopes.project?.mcpServers)
  if (projectTrusted && opts.cwd) {
    for (const discovered of discoverProjectMCPFile(opts.cwd)) {
      if (discovered.enabled === false) continue
      if (seen.has(discovered.name)) continue
      out.push(discovered)
      seen.add(discovered.name)
    }
  }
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
  refreshDirtyMCPSessions,
  registerMCPServers,
}
