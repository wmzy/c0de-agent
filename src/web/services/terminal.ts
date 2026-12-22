import type { PTYInfo as TerminalInfo } from '@shared/types/terminal.js'
import { API_BASE, del, get, getAuthToken, post, put } from '@/services/api.js'
import { appendAuthQuery } from '@/services/authUrl.js'

export type { TerminalInfo }

const terminalAPI = {
  list: () => get<{ terminals: TerminalInfo[] }>('/api/terminal'),
  create: (params?: {
    cwd?: string
    cols?: number
    rows?: number
    title?: string
    shell?: string
    projectId?: string
  }) => post<TerminalInfo>('/api/terminal', params ?? {}),
  get: (id: string) => get<TerminalInfo>(`/api/terminal/${id}`),
  resize: (id: string, cols: number, rows: number, title?: string) =>
    put<TerminalInfo>(`/api/terminal/${id}`, { cols, rows, ...(title ? { title } : {}) }),
  kill: (id: string) => del<{ ok: boolean }>(`/api/terminal/${id}`),
}

export function terminalWsUrl(id: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const base = `${proto}//${window.location.host}${API_BASE}/api/terminal/${id}/ws`
  return appendAuthQuery(base, getAuthToken())
}

export { terminalAPI }
