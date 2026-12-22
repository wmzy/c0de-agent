import type { AgentRegistry } from '../core/agents/types.js'
import type { Config } from '../core/config.js'
import type { DB } from '../db/client.js'
import type { chatStream as chatStreamFn } from '../llm/provider.js'
import type { Registry } from '../llm/registry.js'
import type { SharpshooterBackend } from '../memory/backend.js'
import type { HookRunner, PluginRegistry } from '../plugins/types.js'
import type { SessionMode } from '../shared/permissions.js'
import type { Config as SharedConfig } from '../shared/types/config.js'
import type { BashJobs } from '../shared/types/jobs.js'
import type { URLRegistry } from '../shared/types/tool.js'
import type { ToolRegistry } from '../tools/types.js'
import type { HandoffServer, UpdateScheduler } from '../update/index.js'
import type { AgentManager } from './agent-manager.js'
import type { AskManager } from './ask-manager.js'
import type { AuthManager } from './auth-manager.js'
import type { PermissionStore } from './permission/store.js'
import type { PTYManager } from './terminal/pty-manager.js'

type ServerContext = {
  db: DB
  config: Config
  toolRegistry: ToolRegistry
  llmRegistry: Registry
  urlRegistry: URLRegistry
  memoryBackend?: SharpshooterBackend
  hookRunner: HookRunner
  pluginRegistry: PluginRegistry
  agentManager: AgentManager
  permissionStore: PermissionStore
  askManager: AskManager
  bashJobs: BashJobs
  permissionMode: 'default' | 'auto'
  sessionPermissionModes: Map<string, 'default' | 'auto'>
  sessionModes: Map<string, SessionMode>
  sessionAlwaysAllow: Map<string, string[]>
  authToken?: string
  authManager?: AuthManager
  cliToken?: string
  port?: number
  host?: string
  projectRegistries?: Map<string, Registry>
  agentRegistry: AgentRegistry
  workflowRegistry?: import('../core/workflows/registry.js').WorkflowRegistry
  workflowBusyBySession: Map<string, string>
  workflowBusyByScope: Map<string, string>
  updateScheduler: UpdateScheduler
  handoff?: { port: number; server: HandoffServer }
  cwd: string
  ptyManager: PTYManager
  mcpSessions?: import('../mcp/types.js').MCPSession[]
  chatStream?: typeof chatStreamFn
}

type ChatRequest = {
  sessionId: string
  message: string
  provider?: string
  model?: string
  tools?: string[]
}

type ControlRequest = {
  sessionId: string
}

type SteerRequest = {
  sessionId: string
  message: string
}

type ConfirmRequest = {
  toolCallId: string
  approved: boolean
}

type APIErrorBody = {
  error: { code: string; message: string; details?: Record<string, unknown> }
}

export type {
  APIErrorBody,
  ChatRequest,
  Config,
  ConfirmRequest,
  ControlRequest,
  HandoffServer,
  ServerContext,
  SharedConfig,
  SteerRequest,
}
