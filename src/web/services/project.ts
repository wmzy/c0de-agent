import { del, get, patch, post } from '@/services/api.js'

import type { Project } from '@/types/index.js'

const projectAPI = {
  list: () => get<Project[]>('/api/projects'),
  current: () => get<Project>('/api/projects/current'),
  get: (id: string) => get<Project>(`/api/projects/${id}`),
  fromDirectory: (directory: string) =>
    post<Project>('/api/projects/from-directory', { directory }),
  updateName: (id: string, name: string) => patch<Project>(`/api/projects/${id}`, { name }),
  relocate: (id: string, directory: string) =>
    post<{ ok: boolean; project: Project }>(`/api/projects/${id}/relocate`, { directory }),
  trust: (id: string) => post<{ ok: boolean; project: Project }>(`/api/projects/${id}/trust`),
  remove: (id: string) => del<{ ok: boolean }>(`/api/projects/${id}`),
}

export { projectAPI }

export function currentProjectKey() {
  return ['project', 'current'] as const
}

export function currentProjectQueryOptions() {
  return {
    queryKey: currentProjectKey(),
    queryFn: () => projectAPI.current(),
  }
}

export function projectsKey() {
  return ['projects'] as const
}

export function projectKey(id: string) {
  return ['project', id] as const
}
