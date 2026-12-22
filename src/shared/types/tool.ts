import type { SessionMode } from '../permissions.js'
import type { AskQuestion, AskResult } from './ask.js'
import type { JSONSchema, SessionRef } from './base.js'
import type { BashJobs } from './jobs.js'
import type { KanbanStore } from './kanban.js'
import type { TodoPhase } from './todo.js'

export type TodoPhaseLike = TodoPhase

type ToolPermission = 'auto' | 'ask' | 'deny'

type RecallScope = 'session' | 'project' | 'memory'

type RecallHit = {
  source: RecallScope
  archiveId?: string
  sessionId?: string
  file?: string
  summary?: string
  snippet: string
  createdAt?: number
}

type RecallResult = {
  scope: RecallScope
  hits: RecallHit[]
}

type ToolImage = {
  mediaType: string
  data: string
}

type ToolResult =
  | {
      _tag: 'success'
      output: string
      metadata?: Record<string, unknown>
      shakenAt?: number
      images?: ToolImage[]
    }
  | { _tag: 'error'; error: string; metadata?: Record<string, unknown>; shakenAt?: number }
  | { _tag: 'permission_required'; reason: string }
  | {
      _tag: 'truncated'
      output: string
      truncated: boolean
      totalLines: number
      shakenAt?: number
      images?: ToolImage[]
    }

type URLResolveContext = {
  cwd: string
  session: SessionRef
}

type URLResolver = {
  scheme: string
  resolve: (url: string, ctx: URLResolveContext) => Promise<string>
  write?: (url: string, content: string, ctx: URLResolveContext) => Promise<string>
}

type URLRegistry = {
  resolvers: Map<string, URLResolver>
}

type ResolveResult = { _tag: 'ok'; content: string } | { _tag: 'error'; error: string }

type DebugTransport = {
  write: (chunk: string | Uint8Array) => void
  onData: (handler: (chunk: Uint8Array | string) => void) => void
  onClose: (handler: () => void) => void
  close: () => void
}

type ToolContext = {
  cwd: string
  session: SessionRef
  abort: AbortSignal
  mode?: string
  urlRegistry?: URLRegistry
  steerAgent?: (sessionId: string, message: string) => { delivered: boolean; detail: string }
  askUser?: (questions: AskQuestion[], signal?: AbortSignal) => Promise<AskResult>
  bashJobs?: BashJobs
  sessionMode?: () => SessionMode
  approvePlan?: (sessionId: string, plan: string) => Promise<void> | void
  loadToolSchemas?: (names: string[]) => Promise<{
    loaded: string[]
    alreadyResident: string[]
    unknown: string[]
  }>
  recall?: (query: string, scope?: RecallScope) => Promise<RecallResult>
  runSubAgent?: (input: SubAgentRequest) => Promise<SubAgentResult>
  runSubAgents?: (input: SubAgentRequest[]) => Promise<SubAgentResult[]>
  debugSpawn?: (config: unknown) => DebugTransport
  collectYield?: (data: unknown) => void
  todoState?: {
    get: () => TodoPhaseLike[]
    set: (phases: TodoPhaseLike[]) => void
  }
  kanbanStore?: KanbanStore
}

type TaskItem = {
  description?: string
  role?: string
  assignment: string
}

type SubAgentRequest = {
  agentType: string
  prompt: string
  description?: string
  role?: string
  context?: string
  model?: string
  background?: boolean
}

type SubAgentResult =
  | { _tag: 'success'; output: string; sessionId: string; data?: unknown; patchPath?: string }
  | { _tag: 'error'; error: string; sessionId?: string }
  | { _tag: 'running'; jobId: string; sessionId: string }

type ToolExecutor = (input: unknown, ctx: ToolContext) => Promise<ToolResult>

type ToolMode = {
  name: string
  description: string
  isAvailable: (ctx: ToolContext) => boolean
}

type ToolDef = {
  name: string
  description: string
  parameters: JSONSchema
  permission: ToolPermission
  execute: ToolExecutor
  timeout?: number
  modes?: ToolMode[]
  discoverable?: boolean
}

type ModelToolMetrics = {
  model: string
  tool: string
  mode: string
  attempts: number
  successes: number
  failures: number
  avgLatencyMs: number
  lastUsed: number
}

export type {
  DebugTransport,
  ModelToolMetrics,
  RecallHit,
  RecallResult,
  RecallScope,
  ResolveResult,
  SubAgentRequest,
  SubAgentResult,
  TaskItem,
  ToolContext,
  ToolDef,
  ToolExecutor,
  ToolImage,
  ToolMode,
  ToolPermission,
  ToolResult,
  URLRegistry,
  URLResolveContext,
  URLResolver,
}
