import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveGlobalConfigDir } from '../core/config.js'
import { getLogger } from '../core/logger.js'
import { errorMessage } from '../shared/utils/string.js'
import type { Plugin } from './types.js'

const logger = getLogger('plugins')

type ValidationResult = { valid: true; plugin: Plugin } | { valid: false; error: string }

function validatePluginModule(mod: unknown): ValidationResult {
  const candidate = (mod as { default?: unknown })?.default ?? mod
  if (typeof candidate !== 'object' || candidate === null) {
    return { valid: false, error: 'Plugin module must export an object' }
  }
  const obj = candidate as Record<string, unknown>
  if (typeof obj.name !== 'string' || obj.name.length === 0) {
    return { valid: false, error: 'Plugin must have a non-empty "name" string' }
  }
  if (typeof obj.version !== 'string') {
    return { valid: false, error: 'Plugin must have a "version" string' }
  }
  if (typeof obj.setup !== 'function') {
    return { valid: false, error: 'Plugin must have a "setup" function' }
  }
  return { valid: true, plugin: obj as unknown as Plugin }
}

let reloadSequence = 0

async function loadPlugin(path: string, opts: { bust?: boolean } = {}): Promise<Plugin> {
  const url = pathToFileURL(resolve(path)).href
  const spec = opts.bust ? `${url}?reload=${Date.now()}-${++reloadSequence}` : url
  const mod = await import(/* @vite-ignore */ spec)
  const result = validatePluginModule(mod)
  if (!result.valid) {
    throw new Error(`Invalid plugin at ${path}: ${result.error}`)
  }
  return result.plugin
}

function scanPluginDir(dir: string): { name: string; path: string }[] {
  if (!existsSync(dir)) return []
  const entries = readdirSync(dir)
  const plugins: { name: string; path: string }[] = []
  for (const entry of entries) {
    const fullPath = join(dir, entry)
    try {
      if (!statSync(fullPath).isDirectory()) continue
    } catch {
      continue
    }
    const indexPath = join(fullPath, 'index.js')
    if (existsSync(indexPath)) {
      plugins.push({ name: entry, path: fullPath })
    }
  }
  return plugins
}

async function discoverPlugins(
  projectDir: string,
  opts: { includeProject?: boolean; bust?: boolean } = {},
): Promise<{ name: string; path: string; plugin: Plugin }[]> {
  const projectPluginsDir = join(projectDir, '.c0de', 'plugins')
  const globalPluginsDir = join(resolveGlobalConfigDir(), 'plugins')

  const discovered = [
    ...(opts.includeProject === false ? [] : scanPluginDir(projectPluginsDir)),
    ...scanPluginDir(globalPluginsDir),
  ]

  const results: { name: string; path: string; plugin: Plugin }[] = []
  for (const entry of discovered) {
    try {
      const plugin = await loadPlugin(join(entry.path, 'index.js'), opts.bust ? { bust: true } : {})
      results.push({ name: entry.name, path: entry.path, plugin })
    } catch (e) {
      logger.warn(`[plugin] failed to load "${entry.name}" from ${entry.path}: ${errorMessage(e)}`)
    }
  }
  return results
}

export { discoverPlugins, loadPlugin, scanPluginDir, validatePluginModule }
