import { get, post } from '@/services/api.js'

type UpdateRun = {
  sessionId: string
  title: string
  agentType?: string
  status?: string
  currentTool?: string
}

type UpdateTerminal = { id: string; title: string; shell: string; cwd: string; command?: string }

type UpdateStatus = {
  hasUpdate: boolean
  currentVersion: string
  latestVersion: string
  disabled?: boolean
  impact?: {
    runs: UpdateRun[]
    terminalCount: number
    terminals: UpdateTerminal[]
    pendingPermissionCount?: number
  }
}

type ApplyResult = {
  ok: boolean
  snapshotPath: string
  latestVersion: string
}

const updateAPI = {
  status: () => get<UpdateStatus>('/api/update'),
  apply: (rerunTerminalIds?: string[]) =>
    post<ApplyResult>('/api/update/apply', { rerunTerminalIds: rerunTerminalIds ?? [] }),
}

export type { ApplyResult, UpdateRun, UpdateStatus, UpdateTerminal }
export { updateAPI }

export function updateStatusKey() {
  return ['update-status'] as const
}
