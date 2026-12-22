import { get, post } from '@/services/api.js'

type AgentListItem = {
  name: string
  description: string
  mode: 'subagent' | 'primary' | 'all'
  source: string
  hasTools: boolean
}

type ActiveAgentRun = {
  sessionId: string
  agentType?: string
  parentSessionId?: string
  jobId?: string
  model?: string
  startedAt?: number
  status: 'running' | 'paused' | 'idle' | 'stopped' | 'interrupted'
  currentTool?: string
}

const agentAPI = {
  abort: (sessionId: string) => post<{ aborted: boolean }>('/api/chat/abort', { sessionId }),
  pause: (sessionId: string) => post<{ paused: boolean }>('/api/chat/pause', { sessionId }),
  resume: (sessionId: string) => post<{ resumed: boolean }>('/api/chat/resume', { sessionId }),
  steer: (sessionId: string, message: string) =>
    post<{ steered: boolean }>('/api/chat/steer', { sessionId, message }),
  confirmTool: (toolCallId: string, approved: boolean) =>
    post<{ confirmed: boolean }>('/api/tools/confirm', { toolCallId, approved }),
  listAgents: () => get<{ agents: AgentListItem[] }>('/api/agents'),
  activeSubagents: (parentSessionId: string) =>
    get<{ active: ActiveAgentRun[] }>(
      `/api/agents/active?parentSessionId=${encodeURIComponent(parentSessionId)}`,
    ),
}

export type { ActiveAgentRun, AgentListItem }
export { agentAPI }

export function agentsKey() {
  return ['agents'] as const
}

export function agentsQueryOptions() {
  return {
    queryKey: agentsKey(),
    queryFn: () => agentAPI.listAgents(),
  }
}
