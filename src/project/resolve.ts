import type { SpawnSyncReturns } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { bestEffortGit, gitRaw, strictGitResult } from '../shared/git.js'
import type { GitStatusCode } from '../shared/types/git.js'
import { sha256Hex } from '../shared/utils/hash.js'

export type ResolvedProject = {
  id: string
  worktree: string
  vcs: 'git' | null
  gitRemote: string | null
  gitBranch: string | null
}

function classifyStatus(xy: string): GitStatusCode {
  const x = xy[0]
  const y = xy[1]
  if (x === '!' && y === '!') return 'ignored'
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D'))
    return 'conflict'
  if (x === '?' && y === '?') return 'untracked'
  if (x === 'D' || y === 'D') return 'deleted'
  if (x !== ' ' && x !== '?') return 'staged'
  if (y !== ' ' && y !== '?') return 'modified'
  return 'modified'
}

export function getGitStatus(cwd: string): Record<string, GitStatusCode> | null {
  let result: SpawnSyncReturns<string>
  try {
    result = gitRaw(cwd, ['status', '--porcelain', '-z', '--untracked-files=all'])
  } catch {
    return null
  }
  if (result.error || result.status !== 0) return null
  const raw = result.stdout ?? ''
  const tokens = raw.split('\0')
  const map: Record<string, GitStatusCode> = {}
  let i = 0
  while (i < tokens.length) {
    const token = tokens[i]
    if (!token) break
    const xy = token.slice(0, 2)
    const code = classifyStatus(xy)
    const isRename = xy[0] === 'R' || xy[0] === 'C'
    if (isRename && i + 1 < tokens.length) {
      const rest = token.slice(3)
      if (rest) map[normalizePath(rest)] = code
      i += 2
    } else {
      const rest = token.slice(3)
      if (rest) map[normalizePath(rest)] = code
      i += 1
    }
  }
  return map
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/')
}

export function checkIgnored(cwd: string, paths: string[]): Set<string> {
  if (paths.length === 0) return new Set()
  try {
    const result = gitRaw(cwd, ['check-ignore', '--', ...paths])
    if (result.status !== 0 || result.error) return new Set()
    const raw = result.stdout ?? ''
    return new Set(raw.split('\n').filter(Boolean).map(normalizePath))
  } catch {
    return new Set()
  }
}

export function appendToGitignore(cwd: string, patterns: string[]): void {
  const gitignorePath = join(cwd, '.gitignore')
  let existing = ''
  try {
    existing = readFileSync(gitignorePath, 'utf-8')
  } catch {}
  const existingLines = new Set(
    existing
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean),
  )
  const toAppend = patterns.map((p) => p.trim()).filter((p) => p && !existingLines.has(p))
  if (toAppend.length === 0) return
  const prefix = existing && !existing.endsWith('\n') ? '\n' : ''
  writeFileSync(gitignorePath, `${existing}${prefix}${toAppend.join('\n')}\n`)
}

export function findGitRoot(directory: string): string | null {
  let current = resolve(directory)
  for (let i = 0; i < 64; i++) {
    const dotGit = join(current, '.git')
    if (existsSync(dotGit)) {
      try {
        statSync(dotGit)
        return current
      } catch {}
    }
    const parent = resolve(current, '..')
    if (parent === current) break
    current = parent
  }
  return null
}

function firstRemoteUrl(cwd: string): string {
  const names = bestEffortGit(cwd, ['remote'])
  const first = names
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)[0]
  if (!first) return ''
  return bestEffortGit(cwd, ['remote', 'get-url', '--', first])
}

export function getGitBranch(cwd: string): string | null {
  const branch = bestEffortGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return branch || null
}

export interface GitLastCommit {
  subject: string
  hash: string
  author: string
  date: string
}

export function getGitLastCommit(cwd: string): GitLastCommit | null {
  const line = bestEffortGit(cwd, ['log', '-1', '--format=%s%x1f%h%x1f%an%x1f%cr'])
  if (!line) return null
  const [subject, hash, author, date] = line.split('\x1f')
  if (!subject) return null
  return {
    subject: subject.trim(),
    hash: (hash ?? '').trim(),
    author: (author ?? '').trim(),
    date: (date ?? '').trim(),
  }
}

export function getGitDiffSummary(cwd: string): { diff: string; fileCount: number } | null {
  const diff = bestEffortGit(cwd, ['diff', 'HEAD'])
  const untracked = bestEffortGit(cwd, ['ls-files', '--others', '--exclude-standard'])
  const parts: string[] = []
  if (diff) parts.push(diff)
  if (untracked) {
    const files = untracked
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    if (files.length > 0) {
      parts.push(`Untracked files:\n${files.map((f) => `  ${f}`).join('\n')}`)
    }
  }
  const combined = parts.join('\n\n')
  if (!combined.trim()) return null
  const status = getGitStatus(cwd)
  const fileCount = status ? Object.values(status).filter((c) => c !== 'ignored').length : 0
  return { diff: combined, fileCount }
}

export function performGitCommit(
  cwd: string,
  message: string,
): { hash: string } | { error: string } {
  bestEffortGit(cwd, ['add', '-A'])
  const result = gitRaw(cwd, ['commit', '-m', message], { stderr: true })
  if (result.status !== 0) return strictGitResult(result, 'git commit')
  const hash = bestEffortGit(cwd, ['rev-parse', '--short', 'HEAD'])
  return { hash: hash || 'unknown' }
}

export interface GitBranchInfo {
  name: string
  current: boolean
  lastSubject: string | null
}

export function listGitBranches(cwd: string): GitBranchInfo[] | null {
  const raw = bestEffortGit(cwd, [
    'branch',
    '--format=%(HEAD)%09%(refname:short)%09%(contents:subject)',
  ])
  if (!raw) return null
  return raw
    .split('\n')
    .filter((l) => l.trim())
    .map((line) => {
      const [head, name, subject] = line.split('\t')
      return {
        name: (name ?? '').trim(),
        current: (head ?? '').trim() === '*',
        lastSubject: (subject ?? '').trim() || null,
      }
    })
    .filter((b) => b.name)
}

const INVALID_BRANCH_CHARS = /[\s~^:?*[\]\\]/
const BRANCH_CONTROL_CHARS = /\p{Cc}/u

export function isValidBranchName(name: string): boolean {
  if (!name || name.startsWith('-') || name === '@') return false
  if (INVALID_BRANCH_CHARS.test(name) || BRANCH_CONTROL_CHARS.test(name)) return false
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false
  if (name.startsWith('/') || name.endsWith('/')) return false
  if (name.endsWith('.') || name.endsWith('.lock')) return false
  return name.split('/').every((segment) => segment.length > 0 && !segment.startsWith('.'))
}

function invalidBranchNameError(name: string): { error: string } {
  return {
    error: `Invalid branch name ${JSON.stringify(name)}: must be a valid git ref (no leading "-", no whitespace or ~^:?*[\\, no "..", no leading/trailing "/")`,
  }
}

export function checkoutGitBranch(
  cwd: string,
  branch: string,
): { branch: string } | { error: string } {
  if (!isValidBranchName(branch)) return invalidBranchNameError(branch)
  const result = gitRaw(cwd, ['checkout', branch], { stderr: true })
  if (result.status !== 0) return strictGitResult(result, 'git checkout')
  return { branch }
}

export function createGitBranch(cwd: string, name: string): { branch: string } | { error: string } {
  if (!isValidBranchName(name)) return invalidBranchNameError(name)
  const result = gitRaw(cwd, ['checkout', '-b', name], { stderr: true })
  if (result.status !== 0) return strictGitResult(result, 'git checkout -b')
  return { branch: name }
}

function hash16(input: string): string {
  return sha256Hex(input).slice(0, 16)
}

export function resolveProject(directory: string): ResolvedProject {
  const absolute = resolve(directory)
  const gitRoot = findGitRoot(absolute)

  if (gitRoot) {
    const remote =
      bestEffortGit(gitRoot, ['remote', 'get-url', 'origin']) || firstRemoteUrl(gitRoot)
    const branch = bestEffortGit(gitRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || null
    return {
      id: hash16(gitRoot),
      worktree: gitRoot,
      vcs: 'git',
      gitRemote: remote || null,
      gitBranch: branch,
    }
  }

  return {
    id: hash16(absolute),
    worktree: absolute,
    vcs: null,
    gitRemote: null,
    gitBranch: null,
  }
}
