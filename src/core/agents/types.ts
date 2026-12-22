type AgentSource = 'builtin' | 'user' | 'project'

type AgentMode = 'subagent' | 'primary' | 'all'

interface AgentDefinition {
  name: string
  description: string
  systemPrompt: string
  tools?: string[]
  model?: string
  mode: AgentMode
  isolated?: boolean
  maxRecursion?: number
  outputSchema?: object
  source: AgentSource
  filePath?: string
}

interface AgentRegistry {
  register(def: AgentDefinition): void
  get(name: string): AgentDefinition | undefined
  list(mode?: AgentMode): AgentDefinition[]
  has(name: string): boolean
}

export type { AgentDefinition, AgentMode, AgentRegistry, AgentSource }
