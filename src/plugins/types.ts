import type { PromptRegistry, PromptSection, SlashCommand, SlashRegistry } from '../core/types.js'
import type { AgentConfig } from '../shared/types/agent.js'
import type { Config } from '../shared/types/config.js'
import type { ChatMessage, ChatRequest, ProviderConfig, StreamChunk } from '../shared/types/llm.js'
import type { Message, Session } from '../shared/types/message.js'
import type { ToolContext, ToolDef, ToolResult } from '../shared/types/tool.js'

type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent'

type Logger = {
  debug: (msg: string, ...args: unknown[]) => void
  info: (msg: string, ...args: unknown[]) => void
  warn: (msg: string, ...args: unknown[]) => void
  error: (msg: string, ...args: unknown[]) => void
}

type HookMap = {
  'agent:start': { config: AgentConfig }
  'agent:end': Record<string, never>
  'tool:before': { tool: string; input: unknown; ctx: ToolContext }
  'tool:after': { tool: string; input: unknown; result: ToolResult; ctx: ToolContext }
  'provider:before': { request: ChatRequest }
  'provider:after': { request: ChatRequest; chunks: StreamChunk[] }
  'message:before': { messages: ChatMessage[] }
  'message:after': { message: Message }
  'session:create': { session: Session }
  'session:fork': { source: Session; fork: Session }
  'session:compact': { before: number; after: number }
  'config:resolve': { config: Config }
}

// biome-ignore lint/suspicious/noConfusingVoidType: void is intentional for passthrough semantics
type HookHandler<T> = (data: T) => T | false | void | Promise<T | false | void>

type HookRunnerOptions = {
  timeout?: number
  logger?: Logger
}

type HookRunner = {
  on: <K extends keyof HookMap>(
    event: K,
    handler: HookHandler<HookMap[K]>,
    priority?: number,
  ) => void
  off: <K extends keyof HookMap>(event: K, handler: HookHandler<HookMap[K]>) => void
  runHooks: <K extends keyof HookMap>(event: K, data: HookMap[K]) => Promise<HookMap[K] | false>
  fireHooks: <K extends keyof HookMap>(event: K, data: HookMap[K]) => Promise<void>
  dispose: () => void
}

type Plugin = {
  name: string
  version: string
  description?: string
  setup: (ctx: PluginContext) => void | Promise<void>
  dispose?: () => void | Promise<void>
}

type PluginContext = {
  registerTool: (tool: ToolDef) => void
  registerProvider: (provider: ProviderConfig) => void
  registerCommand: (cmd: SlashCommand) => void
  registerPromptSection: (section: PromptSection) => void
  on: HookRunner['on']
  off: HookRunner['off']
  getConfig: () => Config
  getLogger: (name: string) => Logger
  onDispose: (handler: () => void | Promise<void>) => void
}

type PluginStatus = 'loaded' | 'active' | 'error' | 'inactive'

type PluginRegistrations = {
  tools: string[]
  providers: string[]
  commands: string[]
  promptSections: string[]
}

type PluginRecord = {
  plugin: Plugin
  status: PluginStatus
  error?: string
  disposeHandlers: (() => void | Promise<void>)[]
  registrations: PluginRegistrations
}

type PluginRegistry = {
  plugins: Map<string, PluginRecord>
  hookRunner: HookRunner
  slashRegistry: SlashRegistry
  promptRegistry: PromptRegistry
}

type PluginServices = {
  config: Config
  toolRegistry: unknown
  llmRegistry: unknown
}

export type {
  AgentConfig,
  ChatMessage,
  ChatRequest,
  Config,
  HookHandler,
  HookMap,
  HookRunner,
  HookRunnerOptions,
  Logger,
  LogLevel,
  Message,
  Plugin,
  PluginContext,
  PluginRecord,
  PluginRegistrations,
  PluginRegistry,
  PluginServices,
  PluginStatus,
  ProviderConfig,
  Session,
  StreamChunk,
  ToolContext,
  ToolDef,
  ToolResult,
}
