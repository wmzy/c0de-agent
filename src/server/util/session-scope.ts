import { type Config, loadConfigScopes, mergeConfig } from '../../core/config.js'
import { buildRegistryFromConfig } from '../../core/provider-registry.js'
import type { Registry } from '../../llm/registry.js'
import type { ServerContext } from '../types.js'

const PROVIDER_REGISTRY_KEY_PREFIX = 'provider-config:'

export type SessionScope = {
  config: Config
  projectScope: Partial<Config> | undefined
  registry: Registry
}

export type SessionScopeOptions = {
  cwd: string
  registryKey?: string
  buildWithoutKey?: boolean
  baseline?: 'service' | 'disk'
}

export function resolveSessionScope(ctx: ServerContext, opts: SessionScopeOptions): SessionScope {
  if (opts.baseline === 'disk') {
    const scopes = loadConfigScopes(opts.cwd)
    const config = mergeConfig(scopes.global, scopes.project)
    let registry = ctx.llmRegistry
    if (config.providers.length > 0) {
      const key = opts.registryKey ? PROVIDER_REGISTRY_KEY_PREFIX + opts.registryKey : undefined
      const cached = key ? ctx.projectRegistries?.get(key) : undefined
      registry = cached ?? buildRegistryFromConfig(config)
      if (key && !cached) ctx.projectRegistries?.set(key, registry)
    }
    return { config, projectScope: scopes.project, registry }
  }

  const projectScope = opts.cwd === ctx.cwd ? undefined : loadConfigScopes(opts.cwd).project
  const config = projectScope ? mergeConfig(ctx.config, projectScope) : ctx.config
  let registry = ctx.llmRegistry
  if (projectScope) {
    const cached = opts.registryKey ? ctx.projectRegistries?.get(opts.registryKey) : undefined
    if (cached) {
      registry = cached
    } else if (config.providers.length > 0 && (opts.registryKey || opts.buildWithoutKey)) {
      registry = buildRegistryFromConfig(config)
      if (opts.registryKey) ctx.projectRegistries?.set(opts.registryKey, registry)
    }
  }
  return { config, projectScope, registry }
}

export function invalidateProjectRegistries(ctx: ServerContext, projectId: string): void {
  ctx.projectRegistries?.delete(projectId)
  ctx.projectRegistries?.delete(PROVIDER_REGISTRY_KEY_PREFIX + projectId)
}
