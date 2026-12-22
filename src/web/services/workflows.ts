import { appendQuery, del, get, post, withProjectId } from '@/services/api.js'

type WorkflowInfo = {
  name: string
  description: string
  argsHint?: string
  phases?: string[]
  source: string
  overrides?: 'builtin' | 'user' | null
}

type WorkflowListPayload = {
  workflows: WorkflowInfo[]
  trustRequired?: boolean
}

type WorkflowDetail = WorkflowInfo & {
  sourceCode: string
}

type WorkflowSavePayload = {
  name: string
  source: string
  target: 'project' | 'user'
  projectId?: string
  overwrite?: boolean
}

type WorkflowRemoveTarget = 'project' | 'user'

const workflowsAPI = {
  list: (projectId?: string) =>
    get<WorkflowListPayload>(withProjectId('/api/workflows', projectId)),
  get: (name: string, projectId?: string) =>
    get<WorkflowDetail>(withProjectId(`/api/workflows/${encodeURIComponent(name)}`, projectId)),
  save: (payload: WorkflowSavePayload) =>
    post<{ ok: boolean; name: string; filePath: string }>('/api/workflows', payload),
  remove: (name: string, projectId: string | undefined, target: WorkflowRemoveTarget) =>
    del<{ ok: boolean }>(
      appendQuery(`/api/workflows/${encodeURIComponent(name)}`, { projectId, target }),
    ),
}

export type { WorkflowDetail, WorkflowInfo, WorkflowListPayload, WorkflowSavePayload }
export { workflowsAPI }

export function workflowsKey(projectId?: string) {
  return ['workflows', projectId] as const
}

export function workflowsQueryOptions(projectId?: string) {
  return {
    queryKey: workflowsKey(projectId),
    queryFn: () => workflowsAPI.list(projectId),
  }
}
