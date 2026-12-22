import type { SpawnSyncReturns } from 'node:child_process'
import { execFileSync, spawnSync } from 'node:child_process'

export const GIT_MAX_BUFFER = 10 * 1024 * 1024

export function gitRaw(
  cwd: string,
  args: string[],
  options?: { stderr?: boolean },
): SpawnSyncReturns<string> {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', options?.stderr === true ? 'pipe' : 'ignore'],
    maxBuffer: GIT_MAX_BUFFER,
  })
}

export function bestEffortGit(cwd: string, args: string[]): string {
  try {
    const result = gitRaw(cwd, args)
    if (result.status !== 0 || result.error) return ''
    return (result.stdout ?? '').trim()
  } catch {
    return ''
  }
}

export function strictGit(cwd: string, args: string[], input?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    ...(input !== undefined && { input }),
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: GIT_MAX_BUFFER,
  }).trim()
}

export function strictGitResult(
  result: SpawnSyncReturns<string>,
  label: string,
): { error: string } {
  const stderr = (result.stderr ?? '').trim()
  return { error: stderr || `${label} failed (exit ${result.status})` }
}
