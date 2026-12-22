import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { projectAPI, projectsKey } from '@/services/project.js'
import {
  deletedOrphansCountKey,
  deletedOrphansKey,
  deletedSessionsKey,
  sessionAPI,
  sessionMessagesKey,
  sessionsRootKey,
  sessionTreeKey,
} from '@/services/session.js'

export function invalidateSessionLists(
  qc: QueryClient,
  opts: { deleted?: boolean } = {},
): Promise<void> {
  const jobs = [
    qc.invalidateQueries({ queryKey: sessionsRootKey() }),
    qc.invalidateQueries({ queryKey: sessionTreeKey() }),
  ]
  if (opts.deleted) {
    jobs.push(qc.invalidateQueries({ queryKey: deletedSessionsKey() }))
  }
  return Promise.all(jobs).then(() => undefined)
}

export function useSessionTree() {
  return useQuery({ queryKey: sessionTreeKey(), queryFn: () => sessionAPI.tree() })
}

export function useMessages(sessionId: string | null) {
  return useQuery({
    queryKey: sessionMessagesKey(sessionId ?? ''),
    queryFn: () => sessionAPI.messages(sessionId ?? ''),
    enabled: !!sessionId,
  })
}

export function useCreateSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (params?: { title?: string; directory?: string; projectId?: string }) =>
      sessionAPI.create(params),
    onSuccess: () => {
      void invalidateSessionLists(qc)
    },
  })
}

export function useDeleteSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => sessionAPI.remove(id),
    onSuccess: () => {
      void invalidateSessionLists(qc, { deleted: true })
    },
  })
}

export function useDeletedSessions(projectId?: string) {
  return useQuery({
    queryKey: deletedSessionsKey(projectId),
    queryFn: () => sessionAPI.deleted(projectId),
  })
}

export function useDeletedOrphans(enabled: boolean) {
  return useQuery({
    queryKey: deletedOrphansKey(),
    queryFn: () => sessionAPI.deletedOrphans(),
    enabled,
  })
}

export function useDeletedOrphansCount() {
  return useQuery({
    queryKey: deletedOrphansCountKey(),
    queryFn: () => sessionAPI.deletedOrphansCount(),
  })
}

export function useRestoreSession() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      projectId,
      restoreMode,
    }: {
      id: string
      projectId?: string
      restoreMode?: 'auto' | 'current-project'
    }) => sessionAPI.restore(id, projectId, restoreMode),
    onSuccess: () => {
      void invalidateSessionLists(qc, { deleted: true })
    },
  })
}

export function useProjects() {
  return useQuery({ queryKey: projectsKey(), queryFn: () => projectAPI.list(), staleTime: 30_000 })
}
