import { getLogger } from '../core/logger.js'
import { createPromptRegistry, registerPromptSection } from '../core/prompt-registry.js'
import { createSlashRegistry } from '../core/slash.js'
import type { Registry as LLMRegistry } from '../llm/registry.js'
import { registerProvider as registerLLMProvider } from '../llm/registry.js'
import type { ProviderConfig } from '../shared/types/llm.js'
import { errorMessage } from '../shared/utils/string.js'
import { registerTool } from '../tools/registry.js'
import type { ToolRegistry } from '../tools/types.js'
import { createLogger } from './logger.js'
import type {
  HookRunner,
  Logger,
  Plugin,
  PluginContext,
  PluginRecord,
  PluginRegistry,
  PluginServices,
  ToolDef,
} from './types.js'

const logger = getLogger('plugins')

type PluginContextRegistries = {
  slashRegistry: PluginRegistry['slashRegistry']
  promptRegistry: PluginRegistry['promptRegistry']
  registrations: PluginRecord['registrations']
}

function createPluginContext(
  services: PluginServices,
  hookRunner: HookRunner,
  disposeHandlers: (() => void | Promise<void>)[],
  registries?: PluginContextRegistries,
): PluginContext {
  const toolRegistry = services.toolRegistry as ToolRegistry
  const llmRegistry = services.llmRegistry as LLMRegistry
  const slashRegistry = registries?.slashRegistry ?? createSlashRegistry()
  const promptRegistry = registries?.promptRegistry ?? createPromptRegistry()
  const tracked = registries?.registrations

  return {
    registerTool: (tool: ToolDef) => {
      registerTool(toolRegistry, tool)
      tracked?.tools.push(tool.name)
    },
    registerProvider: (provider: ProviderConfig) => {
      if (provider.baseURL) {
        registerLLMProvider(llmRegistry, {
          name: provider.name,
          baseURL: provider.baseURL,
          apiKey: provider.apiKey,
        })
        tracked?.providers.push(provider.name)
      } else {
        logger.warn(`[plugin] registerProvider 跳过无 baseURL 的 provider "${provider.name}"`)
      }
    },
    registerCommand: (cmd) => {
      slashRegistry.register({ ...cmd, plugin: true })
      tracked?.commands.push(cmd.name)
    },
    registerPromptSection: (section) => {
      registerPromptSection(promptRegistry, section)
      tracked?.promptSections.push(section.id)
    },
    on: hookRunner.on,
    off: hookRunner.off,
    getConfig: () => services.config,
    getLogger: (name: string): Logger => createLogger(name),
    onDispose: (handler: () => void | Promise<void>) => {
      disposeHandlers.push(handler)
    },
  }
}

async function activatePlugin(
  registry: PluginRegistry,
  plugin: Plugin,
  services: PluginServices,
): Promise<void> {
  const record = registry.plugins.get(plugin.name)
  if (!record) return
  if (record.status === 'active') return

  record.registrations = { tools: [], providers: [], commands: [], promptSections: [] }
  const ctx = createPluginContext(services, registry.hookRunner, record.disposeHandlers, {
    slashRegistry: registry.slashRegistry,
    promptRegistry: registry.promptRegistry,
    registrations: record.registrations,
  })
  try {
    await plugin.setup(ctx)
    record.status = 'active'
    record.error = undefined
  } catch (err) {
    record.status = 'error'
    record.error = errorMessage(err)
    logger.warn(`[plugin] "${plugin.name}" setup() 失败：${record.error}`)
  }
}

async function deactivatePlugin(registry: PluginRegistry, name: string): Promise<void> {
  const record = registry.plugins.get(name)
  if (!record) return

  for (const handler of record.disposeHandlers) {
    try {
      await handler()
    } catch {}
  }
  record.disposeHandlers = []
  for (const name of record.registrations.commands) {
    registry.slashRegistry.unregister(name)
  }
  for (const id of record.registrations.promptSections) {
    registry.promptRegistry.sections.delete(id)
  }
  record.registrations = { tools: [], providers: [], commands: [], promptSections: [] }

  if (record.plugin.dispose) {
    try {
      await record.plugin.dispose()
    } catch {}
  }

  record.status = 'inactive'
}

async function deactivateAll(registry: PluginRegistry): Promise<void> {
  const names = Array.from(registry.plugins.keys())
  await Promise.all(names.map((name) => deactivatePlugin(registry, name)))
}

type PluginInfo = {
  name: string
  version: string
  description?: string
  status: PluginRecord['status']
  error?: string
  registrations: PluginRecord['registrations']
}

function listPluginInfo(registry: PluginRegistry): PluginInfo[] {
  return Array.from(registry.plugins.values())
    .map((record) => ({
      name: record.plugin.name,
      version: record.plugin.version,
      ...(record.plugin.description ? { description: record.plugin.description } : {}),
      status: record.status,
      ...(record.error ? { error: record.error } : {}),
      registrations: {
        tools: [...record.registrations.tools],
        providers: [...record.registrations.providers],
        commands: [...record.registrations.commands],
        promptSections: [...record.registrations.promptSections],
      },
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export type { PluginInfo }
export { activatePlugin, createPluginContext, deactivateAll, deactivatePlugin, listPluginInfo }
