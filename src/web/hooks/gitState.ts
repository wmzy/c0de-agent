import type { QueryClient } from '@tanstack/react-query'
import { fileAPI } from '@/services/file.js'
import { projectsKey } from '@/services/project.js'

export function gitStatusKey(projectId: string) {
  return ['files', 'git-status', projectId] as const
}

export function gitStatusQueryOptions(projectId: string) {
  return {
    queryKey: gitStatusKey(projectId),
    queryFn: () => fileAPI.gitStatus(projectId),
    refetchInterval: 30_000,
  }
}

export function gitLastCommitKey(projectId: string) {
  return ['files', 'git-last-commit', projectId] as const
}

export function gitLastCommitQueryOptions(projectId: string) {
  return {
    queryKey: gitLastCommitKey(projectId),
    queryFn: () => fileAPI.gitLastCommit(projectId),
    refetchInterval: 30_000,
  }
}

export function gitBranchesKey(projectId: string) {
  return ['files', 'git-branches', projectId] as const
}

export function gitBranchesQueryOptions(projectId: string) {
  return {
    queryKey: gitBranchesKey(projectId),
    queryFn: () => fileAPI.gitBranches(projectId),
  }
}

export function invalidateGitState(qc: QueryClient, projectId: string): void {
  qc.invalidateQueries({ queryKey: projectsKey() })
  qc.invalidateQueries({ queryKey: gitStatusKey(projectId) })
  qc.invalidateQueries({ queryKey: gitLastCommitKey(projectId) })
  qc.invalidateQueries({ queryKey: gitBranchesKey(projectId) })
}
