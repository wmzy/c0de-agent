import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strictGit } from '../shared/git.js'
import { errorMessage } from '../shared/utils/string.js'
import { getLogger } from './logger.js'

const logger = getLogger('core.worktree')

async function createWorktree(repoRoot: string, branchName: string): Promise<string> {
  const wtDir = await mkdtemp(join(tmpdir(), `c0de-wt-${branchName}-`))
  strictGit(repoRoot, ['worktree', 'add', '--detach', wtDir, 'HEAD'])
  return wtDir
}

async function captureDeltaPatch(worktreeDir: string): Promise<string> {
  strictGit(worktreeDir, ['add', '-A'])
  return strictGit(worktreeDir, ['diff', '--cached', '--binary'])
}

async function applyPatchToParent(
  repoRoot: string,
  patch: string,
  commitMessage: string,
): Promise<{ commitSha: string; warnings: string[] }> {
  if (!patch.trim()) {
    return { commitSha: strictGit(repoRoot, ['rev-parse', 'HEAD']), warnings: [] }
  }
  try {
    strictGit(repoRoot, ['apply'], patch)
  } catch (e) {
    logger.warn(`[worktree] git apply failed, retrying with --3way: ${errorMessage(e)}`)
    strictGit(repoRoot, ['apply', '--3way'], patch)
  }
  strictGit(repoRoot, ['add', '-A'])
  strictGit(repoRoot, ['commit', '-m', commitMessage])
  return { commitSha: strictGit(repoRoot, ['rev-parse', 'HEAD']), warnings: [] }
}

function removeWorktree(repoRoot: string, worktreeDir: string): void {
  try {
    strictGit(repoRoot, ['worktree', 'remove', '--force', worktreeDir])
  } catch (e) {
    logger.warn(`[worktree] worktree cleanup failed: ${errorMessage(e)}`)
  }
}

export { applyPatchToParent, captureDeltaPatch, createWorktree, removeWorktree }
