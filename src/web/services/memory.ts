import { del, get, post } from '@/services/api.js'

type MemoryFileInfo = {
  name: string
  content: string
  tokens: number
}

type MemoryState = {
  projectId: string
  cwd: string
  configured: boolean
  canConsolidate: boolean
  injectionTokenLimit: number
  totalTokens: number
  queueDepth: number
  lastConsolidatedAt: number
  lastResult?: { at: number; sessions: number; deltas: number; model: string }
  lastError?: { at: number; message: string; failures?: number }
  files: MemoryFileInfo[]
}

type MemoryConsolidationResult = {
  ran: boolean
  reason?: string
  [key: string]: unknown
}

const memoryAPI = {
  get: (projectId: string) => get<MemoryState>(`/api/memory/${encodeURIComponent(projectId)}`),
  consolidate: (projectId: string) =>
    post<{ result: MemoryConsolidationResult }>(
      `/api/memory/${encodeURIComponent(projectId)}/consolidate`,
      {},
    ),
  clear: (projectId: string) =>
    del<{ ok: boolean }>(`/api/memory/${encodeURIComponent(projectId)}`),
}

export type { MemoryConsolidationResult, MemoryFileInfo, MemoryState }
export { memoryAPI }

function memoryKey(projectId: string) {
  return ['memory', projectId] as const
}

export { memoryKey }
