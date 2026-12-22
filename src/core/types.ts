import type { DB } from '../db/client.js'
import type { chat as ChatFn } from '../llm/provider.js'
import type { Registry } from '../llm/registry.js'
import type { HookRunner } from '../plugins/types.js'
import type { SessionMode } from '../shared/permissions.js'
import type {
  AgentConfig,
  AgentError,
  AgentEvent,
  AgentState,
  AgentStatus,
  LLMSegment,
  PendingToolCall,
  TokenBudget,
} from '../shared/types/agent.js'
import type { AskQuestion, AskResult } from '../shared/types/ask.js'
import type { BashJobs } from '../shared/types/jobs.js'
import type { ChatTool } from '../shared/types/llm.js'
import type { Message } from '../shared/types/message.js'
import type { DebugTransport, ToolDef, URLRegistry } from '../shared/types/tool.js'
import type { PermissionChecker, ToolRegistry } from '../tools/types.js'
import type { AgentRegistry } from './agents/types.js'
import type { Config } from './config.js'
import type { ContextFileBundle } from './context-files.js'
import type { ModelSkill } from './skills.js'

type ChildRunHandle = {
  sessionId: string
  parentSessionId?: string
  jobId?: string
  state: AgentState
  deps: AgentDependencies
}

type RegisterChildRun = (run: ChildRunHandle) => () => void

type AgentDependencies = {
  db: DB
  llmRegistry: Registry
  toolRegistry: ToolRegistry
  permission: PermissionChecker
  config: Config
  cwd: string
  hookRunner?: HookRunner
  urlRegistry?: URLRegistry
  promptRegistry?: PromptRegistry
  slashRegistry?: SlashRegistry
  titleChatFn?: typeof ChatFn
  debugSpawn?: (config: unknown) => DebugTransport
  agentRegistry?: AgentRegistry
  registerChildRun?: RegisterChildRun
  loadMemoryContext?: (cwd: string) => Promise<string | null>
  streamRuleChecker?: StreamRuleChecker
  steerAgent?: (sessionId: string, message: string) => { delivered: boolean; detail: string }
  askUser?: (questions: AskQuestion[], signal?: AbortSignal) => Promise<AskResult>
  bashJobs?: BashJobs
  sessionMode?: () => SessionMode
  approvePlan?: (sessionId: string, plan: string) => Promise<void> | void
  persistLoadedTools?: (sessionId: string, names: string[]) => Promise<void> | void
  isSessionActive?: (sessionId: string) => boolean
  advisorRuntime?: AdvisorRuntime
}

type StreamRuleMatch = { ruleName: string; injection: string }

type StreamRuleChecker = {
  checkTextDelta: (delta: string) => StreamRuleMatch | null
  resetStream: () => void
}

type AdvisorRuntime = {
  onTurnEnd: (input: {
    sessionId: string
    cwd: string
    messages: Message[]
    willContinue: boolean
  }) => void
  dispose?: () => void
}

type ProjectInfo = {
  name: string
  language: string
  framework?: string
  rootDir: string
  gitBranch?: string
}

type PromptContext = {
  tools: ToolDef[]
  config: AgentConfig
  projectInfo: ProjectInfo
  skills?: ModelSkill[]
  cwd?: string
}

type PromptBuildContext = {
  tools: ToolDef[]
  config: AgentConfig
  projectInfo: ProjectInfo
  skills?: ModelSkill[]
  agents?: string[]
  cwd?: string
  projectTrusted?: boolean
  contextFiles?: ContextFileBundle
  memoryContext?: string
  sessionMode?: SessionMode
  discoverableTools?: Array<{ name: string; description: string }>
}

type PromptSection = {
  id: string
  title?: string
  content: string
  priority: number
  condition?: (ctx: PromptBuildContext) => boolean
  render?: (ctx: PromptBuildContext) => string
}

type PromptRegistry = {
  sections: Map<string, PromptSection>
}

type CommandResult =
  | { _tag: 'success'; message: string }
  | { _tag: 'error'; message: string }
  | { _tag: 'text'; text: string }
  | { _tag: 'compact' }

type SlashRegistry = {
  has: (name: string) => boolean
  get: (name: string) => SlashCommand | undefined
  list: () => SlashCommand[]
  register: (cmd: SlashCommand) => void
  unregister: (name: string) => void
}

type CommandContext = {
  cwd: string
  config: Config
  deps: AgentDependencies
  sessionId?: string
  workflowRegistry?: import('./workflows/registry.js').WorkflowRegistry
  slashRegistry?: SlashRegistry
  channel?: 'web' | 'cli'
}

type SubcommandDef = {
  name: string
  description: string
  usage?: string
}

type SlashCommand = {
  name: string
  description: string
  argsHint?: string
  subcommands?: SubcommandDef[]
  plugin?: boolean
  execute: (args: string, ctx: CommandContext) => Promise<CommandResult>
}

export type {
  AdvisorRuntime,
  AgentConfig,
  AgentDependencies,
  AgentError,
  AgentEvent,
  AgentState,
  AgentStatus,
  ChatTool,
  ChildRunHandle,
  CommandContext,
  CommandResult,
  ContextFileBundle,
  HookRunner,
  LLMSegment,
  PendingToolCall,
  ProjectInfo,
  PromptBuildContext,
  PromptContext,
  PromptRegistry,
  PromptSection,
  RegisterChildRun,
  SlashCommand,
  SlashRegistry,
  StreamRuleChecker,
  StreamRuleMatch,
  SubcommandDef,
  TokenBudget,
}
