import type { MCPServerConfig } from '@shared/types/config.js'
import { get, withProjectId } from '@/services/api.js'

type DiscoveredSkill = {
  name: string
  description?: string
  source?: string
}

type DiscoveryPayload = {
  cwd: string
  projectTrusted: boolean
  skills: DiscoveredSkill[]
  mcpJson: {
    present: boolean
    servers: MCPServerConfig[]
  }
}

const discoveryAPI = {
  get: (projectId?: string) => get<DiscoveryPayload>(withProjectId('/api/discovery', projectId)),
}

function discoveryKey(projectId?: string) {
  return ['discovery', projectId] as const
}

export type { DiscoveredSkill, DiscoveryPayload }
export { discoveryAPI, discoveryKey }
