import { createPromptRegistry } from '../core/prompt-registry.js'
import { createSlashRegistry } from '../core/slash.js'
import type { HookRunner, Plugin, PluginRecord, PluginRegistry } from './types.js'

function createPluginRegistry(hookRunner: HookRunner): PluginRegistry {
  return {
    plugins: new Map(),
    hookRunner,
    slashRegistry: createSlashRegistry(),
    promptRegistry: createPromptRegistry(),
  }
}

function registerPlugin(registry: PluginRegistry, plugin: Plugin): void {
  const record: PluginRecord = {
    plugin,
    status: 'loaded',
    disposeHandlers: [],
    registrations: { tools: [], providers: [], commands: [], promptSections: [] },
  }
  registry.plugins.set(plugin.name, record)
}

export { createPluginRegistry, registerPlugin }
