import type { LLMSegment } from '@shared/types/agent.js'
import type { Message, Session } from '@shared/types/message.js'
import { appendQuery, del, get, patch, post, withProjectId } from '@/services/api.js'

import type {
  CompactionArchive,
  SessionExport,
  SessionTreeNode,
  ShakeRegionView,
} from '@/types/index.js'

const sessionAPI = {
  list: () => get<Session[]>('/api/sessions'),
  tree: () => get<SessionTreeNode[]>('/api/sessions/tree'),
  get: (id: string) => get<Session>(`/api/sessions/${id}`),
  create: (params?: { title?: string; directory?: string; projectId?: string }) =>
    post<Session>('/api/sessions', params ?? {}),
  fork: (id: string, messageIndex: number) =>
    post<Session>(`/api/sessions/${id}/fork`, { messageIndex }),
  remove: (id: string) => del<void>(`/api/sessions/${id}`),
  purgeEmpty: (id: string) => del<{ ok: boolean }>(`/api/sessions/${id}/empty`),
  deleted: (projectId?: string) =>
    get<Session[]>(withProjectId('/api/sessions/deleted', projectId)),
  deletedOrphans: () => get<Session[]>('/api/sessions/deleted?orphan=1'),
  deletedOrphansCount: () => get<{ count: number }>('/api/sessions/deleted/orphans/count'),
  touchOrphansSeen: () =>
    post<{ ok: boolean; touched: number }>('/api/sessions/deleted/orphans/seen'),
  restore: (id: string, projectId?: string, restoreMode?: 'auto' | 'current-project') =>
    post<{
      ok: boolean
      rebound?: boolean
      orphaned?: boolean
      recreatedProject?: { id: string; name: string | null } | null
      restoredAncestorCount?: number
      crossedBatchAncestor?: boolean
      leftBehindDescendantCount?: number
      adoptedCount?: number
    }>(`/api/sessions/${id}/restore`, {
      ...(projectId ? { projectId } : {}),
      ...(restoreMode ? { restoreMode } : {}),
    }),
  rebind: (id: string, projectId: string) =>
    post<{ ok: boolean; projectId: string }>(`/api/sessions/${id}/rebind`, { projectId }),
  messages: (id: string) => get<Message[]>(`/api/sessions/${id}/messages`),
  llmDetails: (id: string) => get<LLMSegment[]>(`/api/sessions/${id}/llm-details`),
  compact: (id: string) =>
    post<{ compacted: boolean; reason?: string }>(`/api/sessions/${id}/compact`, {}),
  removeForever: (id: string) =>
    del<{ ok: boolean; deleted: number }>(`/api/sessions/${id}/forever`),
  emptyTrash: (projectId?: string) =>
    del<{ ok: boolean; deleted: number }>(withProjectId('/api/sessions/deleted', projectId)),
  archives: (id: string, q?: string) =>
    get<{ archives: CompactionArchive[] }>(appendQuery(`/api/sessions/${id}/archives`, { q })),
  rename: (id: string, title: string) =>
    patch<{ ok: boolean; title: string }>(`/api/sessions/${id}`, { title }),
  exportSession: (
    id: string,
    opts?: { includeSnapshots?: boolean; includePermissions?: boolean },
  ) =>
    get<SessionExport>(
      appendQuery(`/api/sessions/${id}/export`, {
        includeSnapshots: opts?.includeSnapshots ? '1' : undefined,
        includePermissions: opts?.includePermissions ? '1' : undefined,
      }),
    ),
  importSession: (
    data: unknown,
    projectId?: string,
    opts?: { importPermissions?: boolean },
  ): Promise<{
    ok: boolean
    sessionId: string
    messageCount: number
    archiveCount: number
    flattened: boolean
    permissionsMigrated: boolean
  }> =>
    post('/api/sessions/import', {
      ...(data as Record<string, unknown>),
      ...(projectId ? { projectId } : {}),
      ...(opts?.importPermissions ? { importPermissions: true } : {}),
    }),
  search: (q: string, projectId?: string, includeDeleted = false) =>
    get<{ results: Array<{ session: Session; matchedBy: 'title' | 'content' }> }>(
      appendQuery('/api/sessions/search', {
        q,
        projectId,
        includeDeleted: includeDeleted ? '1' : undefined,
      }),
    ),
  pendingPermission: (sessionId: string) =>
    get<{
      pending: { toolCallId: string; tool: string; input: unknown } | null
    }>(`/api/permissions/${encodeURIComponent(sessionId)}/pending`),
  branches: (id: string) => get<Session[]>(`/api/sessions/${id}/branches`),
  status: (id: string) => get<{ _tag: string; pauseReason?: string }>(`/api/sessions/${id}/status`),
  open: (id: string) => post<{ ok: boolean }>(`/api/sessions/${id}/open`, {}),
  shakePreview: (id: string) =>
    post<{ regions: ShakeRegionView[] }>(`/api/sessions/${id}/shake/preview`, {}),
  shakeApply: (id: string, regionIds: string[]) =>
    post<{ shaken: number; archiveId: string }>(`/api/sessions/${id}/shake/apply`, { regionIds }),
}

export { sessionAPI }

export function sessionMetaKey(sessionId: string) {
  return ['session', sessionId, 'meta'] as const
}

export function sessionMetaQueryOptions(sessionId: string) {
  return {
    queryKey: sessionMetaKey(sessionId),
    queryFn: () => sessionAPI.get(sessionId),
  }
}

export function llmDetailsKey(sessionId: string) {
  return ['session', sessionId, 'llm-details'] as const
}

export function llmDetailsQueryOptions(sessionId: string) {
  return {
    queryKey: llmDetailsKey(sessionId),
    queryFn: () => sessionAPI.llmDetails(sessionId),
  }
}

export function sessionMessagesKey(sessionId: string) {
  return ['session', sessionId, 'messages'] as const
}

export function sessionMessagesQueryOptions(sessionId: string) {
  return {
    queryKey: sessionMessagesKey(sessionId),
    queryFn: () => sessionAPI.messages(sessionId),
  }
}

export function sessionArchivesPrefix(sessionId: string) {
  return ['session', sessionId, 'archives'] as const
}

export function sessionArchivesKey(sessionId: string, q: string) {
  return [...sessionArchivesPrefix(sessionId), q] as const
}

export function sessionTreeKey() {
  return ['sessions', 'tree'] as const
}

export function sessionsRootKey() {
  return ['sessions'] as const
}

export function deletedSessionsKey(projectId?: string) {
  return projectId
    ? (['sessions', 'deleted', projectId] as const)
    : (['sessions', 'deleted'] as const)
}

export function deletedOrphansKey() {
  return ['sessions', 'deleted', 'orphans'] as const
}

export function deletedOrphansCountKey() {
  return ['sessions', 'deleted', 'orphans-count'] as const
}

export function sessionSearchKey(projectId: string, q: string, includeDeleted: boolean) {
  return ['sessions', 'search', projectId, q, includeDeleted] as const
}
