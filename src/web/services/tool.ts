import { get, withProjectId } from '@/services/api.js'

import type { ToolListItem } from '@/types/index.js'

const toolAPI = {
  list: (projectId?: string) => get<ToolListItem[]>(withProjectId('/api/tools', projectId)),
}

export { toolAPI }

export function toolsKey(projectId?: string) {
  return ['tools', projectId ?? 'server'] as const
}
