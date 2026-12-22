import type { Config } from '../shared/types/config.js'

type RoleName = 'default' | 'smol' | 'slow' | 'plan' | 'commit'

function resolveRoleModel(
  config: Pick<Config, 'roleRouting' | 'defaultProvider' | 'defaultModel'>,
  role: RoleName,
  fallback?: { provider: string; model: string },
): { provider: string; model: string } {
  const entry = role === 'default' ? undefined : config.roleRouting?.[role]
  if (entry) return { provider: entry.provider, model: entry.model }
  return fallback ?? { provider: config.defaultProvider, model: config.defaultModel }
}

export type { RoleName }
export { resolveRoleModel }
