import type { Config } from '@shared/types/config.js'
import { get, patch, withProjectId } from '@/services/api.js'

type ConfigResponse = {
  config: Config
  scopes: {
    global: Partial<Config> | null
    project: Partial<Config> | null
  }
  warnings: string[]
  gitWarning?: string | null
  needsRestart?: boolean
  projectDir?: string
}

const configAPI = {
  get: (projectId?: string) => get<ConfigResponse>(withProjectId('/api/config', projectId)),
  update: (changes: Partial<Config>, scope?: 'global' | 'project', projectId?: string) =>
    patch<ConfigResponse>('/api/config', {
      ...changes,
      ...(scope ? { scope } : {}),
      ...(projectId ? { projectId } : {}),
    }),
}

export type { ConfigResponse }
export { configAPI }
