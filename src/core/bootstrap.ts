import type { DB } from '../db/client.js'
import type { Registry } from '../llm/registry.js'
import { collectScopedMCPServers, registerMCPServers } from '../mcp/index.js'
import type { MCPSession } from '../mcp/types.js'
import type { HookRunner, PluginRegistry } from '../plugins/index.js'
import { initPlugins } from '../plugins/index.js'
import { resolveCwdProjectTrusted } from '../project/index.js'
import type { Config } from '../shared/types/config.js'
import { createDefaultRegistry, type ToolRegistry } from '../tools/index.js'
import { loadConfig, loadConfigScopes } from './config.js'
import { buildRegistryFromConfig } from './provider-registry.js'

type BootstrapOptions = {
  config?: Config
}

type BootstrapResult = {
  config: Config
  toolRegistry: ToolRegistry
  llmRegistry: Registry
  pluginRegistry: PluginRegistry
  hookRunner: HookRunner
  resolvedConfig: Config
  mcpSessions: MCPSession[]
  projectTrusted: boolean
}

async function bootstrapRuntime(
  cwd: string,
  db: DB,
  opts: BootstrapOptions = {},
): Promise<BootstrapResult> {
  const config = opts.config ?? (await loadConfig(cwd))
  const toolRegistry = createDefaultRegistry(config)
  const llmRegistry = buildRegistryFromConfig(config)
  const projectTrusted = await resolveCwdProjectTrusted(db, cwd)
  const {
    pluginRegistry,
    hookRunner,
    config: resolvedConfig,
  } = await initPlugins({
    cwd,
    config,
    toolRegistry,
    llmRegistry,
    projectTrusted,
  })
  const { sessions: mcpSessions } = await registerMCPServers(
    toolRegistry,
    collectScopedMCPServers(loadConfigScopes(cwd), projectTrusted, { cwd }),
  )
  return {
    config,
    toolRegistry,
    llmRegistry,
    pluginRegistry,
    hookRunner,
    resolvedConfig,
    mcpSessions,
    projectTrusted,
  }
}

export type { BootstrapOptions, BootstrapResult }
export { bootstrapRuntime }
