import { loadConfigScopes, mergeConfig } from '../../core/config.js'
import { syncRegistryFromConfig } from '../../core/provider-registry.js'
import type { ServerContext } from '../types.js'

export async function rebuildServerConfig(ctx: ServerContext): Promise<void> {
  const serverScopes = loadConfigScopes(ctx.cwd)
  let config = mergeConfig(serverScopes.global, serverScopes.project)
  const hookResult = await ctx.hookRunner.runHooks('config:resolve', { config })
  if (hookResult !== false) config = hookResult.config
  ctx.config = config
  syncRegistryFromConfig(ctx.llmRegistry, ctx.config)
  ctx.permissionMode = ctx.config.permission.defaultMode
  ctx.projectRegistries?.clear()
}
