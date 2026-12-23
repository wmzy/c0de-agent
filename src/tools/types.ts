import type { AskQuestion } from '../shared/types/ask.js'
import type { JSONSchema } from '../shared/types/base.js'
import type { ChatTool } from '../shared/types/llm.js'
import type { TodoInput } from '../shared/types/todo.js'
import type {
  ToolContext,
  ToolDef,
  ToolExecutor,
  ToolMode,
  ToolPermission,
  ToolResult,
} from '../shared/types/tool.js'

type ToolRegistry = {
  tools: Map<string, ToolDef>
  factories: Map<string, ToolFactory>
}

type ToolFactoryContext = {
  config: Record<string, unknown>
  cwd: string
}

type ToolFactory = (ctx: ToolFactoryContext) => ToolDef | null

type PermissionResult =
  | { _tag: 'allow' }
  | { _tag: 'deny'; reason: string }
  | { _tag: 'ask'; reason: string; toolCallId: string }

type PermissionChecker = {
  check: (tool: ToolDef, input: unknown, ctx: ToolContext) => Promise<PermissionResult>
  confirm: (toolCallId: string, approved: boolean) => void
}

type ValidationResult = { valid: true } | { valid: false; error: string }

type TruncateOptions = {
  maxLines: number
  maxChars: number
  headLines: number
  tailLines: number
}

type TruncateResult = {
  output: string
  truncated: boolean
  totalLines: number
  totalChars: number
}

type AskInput = {
  questions: AskQuestion[]
}

type ReadInput = {
  path: string
  offset?: number | string
  limit?: number
  query?: string
}

type WriteInput = {
  path: string
  content: string
}

type EditInput =
  { path: string; oldText: string; newText: string } | { path: string; patch: string }

type GlobInput = {
  pattern: string
  path?: string
}

type GrepInput = {
  pattern: string
  path?: string
  caseSensitive?: boolean
  maxResults?: number
}

type BashInput = {
  command: string
  cwd?: string
  timeout?: number
  env?: Record<string, string>
  background?: boolean
}

type BashJobInput = {
  op: 'list' | 'read' | 'wait' | 'kill'
  jobId?: string
  timeout?: number
}

type PlanInput = {
  plan: string
}

type LoadToolsInput = {
  names: string[]
}

type RecallInput = {
  query: string
  scope?: 'session' | 'project' | 'memory'
}

type EvalInput = {
  code: string
  reset?: boolean
}

type GrepMatch = {
  file: string
  line: number
  text: string
  match: string
}

export type {
  AskInput,
  BashInput,
  BashJobInput,
  ChatTool,
  EditInput,
  EvalInput,
  GlobInput,
  GrepInput,
  GrepMatch,
  JSONSchema,
  LoadToolsInput,
  PermissionChecker,
  PermissionResult,
  PlanInput,
  ReadInput,
  RecallInput,
  TodoInput,
  ToolContext,
  ToolDef,
  ToolExecutor,
  ToolFactory,
  ToolFactoryContext,
  ToolMode,
  ToolPermission,
  ToolRegistry,
  ToolResult,
  TruncateOptions,
  TruncateResult,
  ValidationResult,
  WriteInput,
}
