import type { AgentConfig } from '../../shared/types/agent.js'
import type { Config } from '../../shared/types/config.js'
import {
  PROJECT_BOUND_TOOLS,
  resolveEnabledToolNames,
  type ToolRegistry,
} from '../../tools/index.js'

export function buildWorkflowAgentConfig(
  config: Config,
  toolRegistry: ToolRegistry,
  projectId: string | undefined,
): AgentConfig {
  return {
    provider: config.defaultProvider,
    model: config.defaultModel,
    tools: resolveEnabledToolNames(toolRegistry, config).filter(
      (n) => Boolean(projectId) || !PROJECT_BOUND_TOOLS.has(n),
    ),
    plugins: config.plugins.enabled,
    agentName: 'default',
  }
}
