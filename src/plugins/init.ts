import { join } from 'node:path'
import type { Config } from '../shared/types/config.js'
import { registerBuiltinHooks } from './builtin.js'
import { createHookRunner } from './hooks.js'
import { activatePlugin, deactivateAll } from './lifecycle.js'
import { discoverPlugins, scanPluginDir } from './loader.js'
import { createPluginRegistry, registerPlugin } from './registry.js'
import type { HookRunner, PluginRegistry, PluginServices } from './types.js'

type InitPluginsOptions = {
  cwd: string
  config: Config
  toolRegistry: unknown
  llmRegistry: unknown
  projectTrusted?: boolean
}

type InitPluginsResult = {
  pluginRegistry: PluginRegistry
  hookRunner: HookRunner
  config: Config
}

type ReloadPluginsOptions = {
  cwd: string
  config: Config
  toolRegistry: unknown
  llmRegistry: unknown
  projectTrusted?: boolean
}

async function activateDiscoveredPlugins(
  pluginRegistry: PluginRegistry,
  services: PluginServices,
  opts: { cwd: string; projectTrusted?: boolean; bust?: boolean },
): Promise<void> {
  const discovered = await discoverPlugins(opts.cwd, {
    includeProject: opts.projectTrusted === true,
    ...(opts.bust ? { bust: true } : {}),
  })
  for (const { plugin } of discovered) {
    registerPlugin(pluginRegistry, plugin)
    await activatePlugin(pluginRegistry, plugin, services)
  }
}

async function initPlugins(opts: InitPluginsOptions): Promise<InitPluginsResult> {
  const hookRunner = createHookRunner()
  const pluginRegistry = createPluginRegistry(hookRunner)
  const services: PluginServices = {
    config: opts.config,
    toolRegistry: opts.toolRegistry,
    llmRegistry: opts.llmRegistry,
  }

  await registerBuiltinHooks(pluginRegistry, services)

  const projectPluginsDir = join(opts.cwd, '.c0de', 'plugins')
  if (opts.projectTrusted !== true) {
    try {
      if (scanPluginDir(projectPluginsDir).length > 0) {
        console.warn(
          `[plugin] 项目插件目录 ${projectPluginsDir} 存在插件，但项目尚未被信任（或信任后风险配置/插件代码已变更）——已跳过加载。\n` +
            `  信任/重新确认方式：c0de trust（CLI），或在 Web 界面遇到信任确认时点击「信任项目」；信任后重启 serve 生效。`,
        )
      }
    } catch {}
  }
  await activateDiscoveredPlugins(pluginRegistry, services, {
    cwd: opts.cwd,
    ...(opts.projectTrusted !== undefined ? { projectTrusted: opts.projectTrusted } : {}),
  })

  let resolvedConfig = opts.config
  const hookResult = await hookRunner.runHooks('config:resolve', { config: opts.config })
  if (hookResult !== false) resolvedConfig = hookResult.config

  return { pluginRegistry, hookRunner, config: resolvedConfig }
}

async function reloadPlugins(
  pluginRegistry: PluginRegistry,
  opts: ReloadPluginsOptions,
): Promise<void> {
  await deactivateAll(pluginRegistry)
  pluginRegistry.hookRunner.dispose()
  pluginRegistry.plugins.clear()

  const services: PluginServices = {
    config: opts.config,
    toolRegistry: opts.toolRegistry,
    llmRegistry: opts.llmRegistry,
  }
  await registerBuiltinHooks(pluginRegistry, services)
  await activateDiscoveredPlugins(pluginRegistry, services, {
    cwd: opts.cwd,
    ...(opts.projectTrusted !== undefined ? { projectTrusted: opts.projectTrusted } : {}),
    bust: true,
  })
}

export type { InitPluginsOptions, InitPluginsResult, ReloadPluginsOptions }
export { initPlugins, reloadPlugins }
