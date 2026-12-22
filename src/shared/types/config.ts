import type { ProviderConfig } from './llm.js'

type MCPServerConfig = {
  name: string
  transport: 'stdio' | 'sse' | 'http'
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
  timeoutMs?: number
  enabled?: boolean
  _source?: string
}

type CompactionConfig = {
  enabled: boolean
  threshold: number
  reserveTokens: number
  keepRecentTokens: number
  midTurnEnabled?: boolean
  compactionModel?: { provider: string; model: string }
}

type ToolMetricsConfig = {
  enabled: boolean
  threshold: number
  minSamples: number
}

type WebSearchConfig = {
  provider: 'auto' | 'duckduckgo' | 'tavily' | 'brave'
  tavilyApiKey?: string
  braveApiKey?: string
}

type AgentsConfig = {
  subagentConcurrency: number
}

type PermissionRule = {
  tool: string
  action: 'allow' | 'deny'
  commandPrefix?: string[]
  pathGlob?: string[]
}

type PermissionConfig = {
  defaultMode: 'default' | 'auto'
  timeoutAction?: 'pause' | 'deny'
  timeoutMs?: number
  expireGraceMs?: number
  rules?: PermissionRule[]
}

type UpdateConfig = {
  enabled: boolean
  intervalMs: number
  initialDelayMs: number
  pauseTimeoutMs?: number
  manualWaitTimeoutMs?: number
}

type SecurityConfig = {
  authEnabled: boolean
  token?: string
  allowedOrigins: string[]
  firstDeviceTtlMs?: number
}

type UsageConfig = {
  monthlyBudgetUsd: number
  globalMonthlyBudgetUsd?: number
  monthlyTokenBudget?: number
  globalMonthlyTokenBudget?: number
  budgetAction?: 'warn' | 'pause' | 'abort'
  tokenBudgetAction?: 'warn' | 'pause' | 'abort'
}

type MemorySharpshooterConfig = {
  intervalMinutes: number
  minPromptLength: number
  injectionTokenLimit: number
  maxFileLines: number
  model?: { provider: string; model: string }
}

type MemoryConfig = {
  backend: 'off' | 'sharpshooter'
  sharpshooter: MemorySharpshooterConfig
}

type AdvisorContinueSeverity = 'off' | 'blocker' | 'concern'

type AdvisorConfig = {
  enabled: boolean
  model?: { provider: string; model: string }
  maxNotesPerUpdate: number
  immuneTurns: number
  continueSeverity?: AdvisorContinueSeverity
}

type AssistConfig = {
  predictionEnabled: boolean
  recapEnabled: boolean
  recapIdleSeconds: number
}

type LspServerUserConfig = {
  command?: string
  args?: string[]
  fileTypes?: string[]
  rootMarkers?: string[]
  initOptions?: Record<string, unknown>
  settings?: Record<string, unknown>
  disabled?: boolean
}

type Config = {
  providers: ProviderConfig[]
  defaultProvider: string
  defaultModel: string
  roleRouting: Record<string, { provider: string; model: string }>
  fallback: {
    enabled: boolean
    maxRetries: number
    retryDelay: number
    chains?: Record<string, { provider: string; model: string }[]>
  }
  compaction: CompactionConfig
  commitModel?: { provider: string; model: string }
  tools: { enabled: string[]; disabled: string[] }
  plugins: { enabled: string[] }
  mcpServers: MCPServerConfig[]
  slashCommands: { enabled: string[] }
  contextFiles: { enabled: boolean; extra: string[] }
  magicKeywords: {
    enabled: boolean
    ultrathink: boolean
    orchestrate: boolean
    workflow: boolean
    chillax: boolean
  }
  debug?: { enabled: boolean }
  lsp: { servers: Record<string, LspServerUserConfig> }
  memory?: MemoryConfig
  advisor?: AdvisorConfig
  assist?: AssistConfig
  toolMetrics: ToolMetricsConfig
  security: SecurityConfig
  websearch: WebSearchConfig
  agents: AgentsConfig
  permission: PermissionConfig
  update: UpdateConfig
  usage: UsageConfig
  theme: 'light' | 'dark' | 'system'
}

export type {
  AdvisorConfig,
  AgentsConfig,
  AssistConfig,
  CompactionConfig,
  Config,
  LspServerUserConfig,
  MCPServerConfig,
  MemoryConfig,
  MemorySharpshooterConfig,
  PermissionConfig,
  PermissionRule,
  SecurityConfig,
  ToolMetricsConfig,
  UpdateConfig,
  UsageConfig,
  WebSearchConfig,
}

export const OPTIONAL_TOP_LEVEL_KEYS: readonly string[] = ['commitModel']
