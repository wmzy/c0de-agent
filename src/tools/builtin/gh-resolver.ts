import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import type { URLResolveContext, URLResolver } from '../../shared/types/tool.js'
import { decodeSegment, stripScheme } from './agent-resolver.js'

type Scheme = 'issue' | 'pr'

const GH_TIMEOUT_MS = 15_000
const MAX_CONTENT_BYTES = 100 * 1024
const GH_MAX_BUFFER = 4 * 1024 * 1024
const DEFAULT_REPO_TTL_MS = 60_000

type GhExecResult = { stdout: string; stderr: string }

type GhExecFn = (args: string[], cwd: string) => Promise<GhExecResult>

type FetchJsonFn = (args: string[], cwd: string) => Promise<unknown>

type GhResolverOpts = {
  exec?: GhExecFn
  fetchJson?: FetchJsonFn
  defaultRepoTtlMs?: number
}

type GhResolvers = {
  issueResolver: URLResolver
  prResolver: URLResolver
}

const execFileAsync = promisify(execFileCallback)

function defaultExec(args: string[], cwd: string): Promise<GhExecResult> {
  return execFileAsync('gh', args, { cwd, timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER })
}

function parsePositiveDecimalInt(raw: string): number | undefined {
  if (!/^\d+$/.test(raw)) return undefined
  const value = Number(raw)
  return value > 0 ? value : undefined
}

type ParsedGhUrl = {
  repo?: string
  number: number
  diff: boolean
}

function parseGhUrl(url: string, scheme: Scheme): ParsedGhUrl {
  const parts = stripScheme(url)
    .split('/')
    .map(decodeSegment)
    .filter((p) => p.length > 0)
  const [first = '', second = '', third = '', fourth = ''] = parts
  const usage = `Expected ${scheme}://<number> or ${scheme}://<owner>/<repo>/<number>${
    scheme === 'pr' ? ' (PRs also accept a /diff suffix)' : ''
  }`
  if (parts.length === 1) {
    const number = parsePositiveDecimalInt(first)
    if (number === undefined) {
      throw new Error(`Invalid ${scheme}:// number: ${first}. ${usage}.`)
    }
    return { number, diff: false }
  }
  if (parts.length === 2) {
    if (scheme === 'pr' && second === 'diff') {
      const number = parsePositiveDecimalInt(first)
      if (number !== undefined) return { number, diff: true }
    }
    throw new Error(`Invalid ${scheme}:// URL: missing item number. ${usage}.`)
  }
  if (parts.length === 3) {
    if (scheme === 'pr' && second === 'diff' && parsePositiveDecimalInt(first) !== undefined) {
      throw new Error(
        `Invalid pr:// diff sub-path "${third}". Only pr://<n>/diff is supported; per-file slices are not available.`,
      )
    }
    const number = parsePositiveDecimalInt(third)
    if (number === undefined) {
      throw new Error(`Invalid ${scheme}:// number: ${third}. ${usage}.`)
    }
    return { repo: `${first}/${second}`, number, diff: false }
  }
  if (parts.length === 4) {
    if (scheme === 'issue') {
      throw new Error(
        'Invalid issue:// URL. Issues do not have a diff; use pr://<owner>/<repo>/<n>/diff for pull requests.',
      )
    }
    if (fourth !== 'diff') {
      throw new Error(`Invalid pr:// suffix "${fourth}". Expected pr://<owner>/<repo>/<n>/diff.`)
    }
    const number = parsePositiveDecimalInt(third)
    if (number === undefined) {
      throw new Error(`Invalid pr:// number: ${third}. Expected pr://<owner>/<repo>/<n>/diff.`)
    }
    return { repo: `${first}/${second}`, number, diff: true }
  }
  throw new Error(`Invalid ${scheme}:// URL. ${usage}.`)
}

function firstLine(text: string): string {
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed) return trimmed
  }
  return ''
}

function translateGhError(err: unknown, args: string[]): Error {
  const info = err as { code?: unknown; killed?: unknown; message?: unknown; stderr?: unknown }
  if (info?.code === 'ENOENT') {
    return new Error('gh CLI not found on PATH. Install it from https://cli.github.com/ and retry.')
  }
  const message = typeof info?.message === 'string' ? info.message : String(err)
  const stderr = typeof info?.stderr === 'string' ? info.stderr : ''
  const text = `${message}\n${stderr}`
  if (
    /gh auth login|not logged in|To get started with GitHub CLI|requires authentication/i.test(text)
  ) {
    const detail = firstLine(stderr) || firstLine(message) || 'authentication required'
    return new Error(
      `gh is not authenticated (${detail}). Run \`gh auth login\` (or export GH_TOKEN/GITHUB_TOKEN) and retry.`,
    )
  }
  if (info?.killed === true || /TIMEDOUT/i.test(message)) {
    return new Error(`gh ${args.join(' ')} timed out after ${GH_TIMEOUT_MS / 1000}s.`)
  }
  return new Error(
    `gh ${args.join(' ')} failed: ${firstLine(stderr) || firstLine(message) || 'unknown error'}`,
  )
}

function makeRunner(exec: GhExecFn): GhExecFn {
  return async (args, cwd) => {
    try {
      return await exec(args, cwd)
    } catch (err) {
      throw translateGhError(err, args)
    }
  }
}

function makeGhJsonFetch(exec: GhExecFn): FetchJsonFn {
  return async (args, cwd) => {
    const { stdout } = await exec(args, cwd)
    try {
      return JSON.parse(stdout)
    } catch {
      throw new Error(`gh ${args.join(' ')}: output is not valid JSON`)
    }
  }
}

const ISSUE_FIELDS = [
  'number',
  'title',
  'state',
  'stateReason',
  'author',
  'labels',
  'createdAt',
  'updatedAt',
  'url',
  'body',
  'comments',
]

const PR_FIELDS = [
  'number',
  'title',
  'state',
  'isDraft',
  'author',
  'labels',
  'createdAt',
  'updatedAt',
  'mergedAt',
  'baseRefName',
  'headRefName',
  'additions',
  'deletions',
  'changedFiles',
  'url',
  'body',
  'comments',
]

function loginOf(author: unknown): string {
  if (
    author &&
    typeof author === 'object' &&
    typeof (author as { login?: unknown }).login === 'string'
  ) {
    return (author as { login: string }).login
  }
  return '?'
}

function labelsOf(labels: unknown): string[] {
  if (!Array.isArray(labels)) return []
  return labels.flatMap((label) =>
    label && typeof label === 'object' && typeof (label as { name?: unknown }).name === 'string'
      ? [(label as { name: string }).name]
      : [],
  )
}

type GhComment = { author?: unknown; body?: unknown; createdAt?: unknown }

function commentsOf(data: Record<string, unknown>): GhComment[] {
  const raw = data.comments
  if (!Array.isArray(raw)) return []
  return raw.filter((c): c is GhComment => !!c && typeof c === 'object')
}

function numberText(value: unknown): string {
  return typeof value === 'number' ? String(value) : '?'
}

function titleText(value: unknown): string {
  return typeof value === 'string' && value ? value : '(no title)'
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function renderIssue(repo: string, data: Record<string, unknown>): string {
  const state = stringOrUndefined(data.state)?.toLowerCase() ?? '?'
  const stateReason = stringOrUndefined(data.stateReason)
  const lines: string[] = [
    `# Issue ${repo}#${numberText(data.number)}: ${titleText(data.title)}`,
    '',
    `- **State:** ${state}${stateReason ? ` (${stateReason})` : ''}`,
    `- **Author:** @${loginOf(data.author)}`,
  ]
  const labels = labelsOf(data.labels)
  if (labels.length > 0) lines.push(`- **Labels:** ${labels.join(', ')}`)
  const created = stringOrUndefined(data.createdAt)
  if (created) lines.push(`- **Created:** ${created}`)
  const updated = stringOrUndefined(data.updatedAt)
  if (updated) lines.push(`- **Updated:** ${updated}`)
  const url = stringOrUndefined(data.url)
  if (url) lines.push(`- **URL:** ${url}`)
  lines.push('', '## Body', '')
  const body = stringOrUndefined(data.body)
  lines.push(body ?? '_No body._')
  pushComments(lines, data)
  lines.push('')
  return lines.join('\n')
}

function pushComments(lines: string[], data: Record<string, unknown>): void {
  const comments = commentsOf(data)
  if (comments.length === 0) return
  lines.push('', `## Comments (${comments.length})`)
  for (const comment of comments) {
    const createdAt = stringOrUndefined(comment.createdAt)
    lines.push('', `**@${loginOf(comment.author)}**${createdAt ? ` · ${createdAt}` : ''}`, '')
    lines.push(stringOrUndefined(comment.body) ?? '_(empty comment)_')
  }
}

function renderPr(repo: string, data: Record<string, unknown>): string {
  const number = numberText(data.number)
  const draft = data.isDraft === true ? ' [draft]' : ''
  const lines: string[] = [
    `# Pull Request ${repo}#${number}: ${titleText(data.title)}`,
    '',
    `- **State:** ${stringOrUndefined(data.state)?.toLowerCase() ?? '?'}${draft}`,
    `- **Author:** @${loginOf(data.author)}`,
  ]
  const labels = labelsOf(data.labels)
  if (labels.length > 0) lines.push(`- **Labels:** ${labels.join(', ')}`)
  const head = stringOrUndefined(data.headRefName)
  const base = stringOrUndefined(data.baseRefName)
  if (head && base) lines.push(`- **Branch:** ${head} → ${base}`)
  if (
    typeof data.additions === 'number' &&
    typeof data.deletions === 'number' &&
    typeof data.changedFiles === 'number'
  ) {
    lines.push(
      `- **Changes:** +${data.additions} −${data.deletions} across ${data.changedFiles} file${data.changedFiles === 1 ? '' : 's'}`,
    )
  }
  const created = stringOrUndefined(data.createdAt)
  if (created) lines.push(`- **Created:** ${created}`)
  const updated = stringOrUndefined(data.updatedAt)
  if (updated) lines.push(`- **Updated:** ${updated}`)
  const merged = stringOrUndefined(data.mergedAt)
  if (merged) lines.push(`- **Merged:** ${merged}`)
  const url = stringOrUndefined(data.url)
  if (url) lines.push(`- **URL:** ${url}`)
  lines.push('', '## Body', '')
  lines.push(stringOrUndefined(data.body) ?? '_No body._')
  pushComments(lines, data)
  lines.push('', '---', '', `Diff: \`pr://${repo}/${number}/diff\``, '')
  return lines.join('\n')
}

function renderDiff(repo: string, number: number, diff: string): string {
  const trimmed = diff.replace(/\s+$/, '')
  if (!trimmed) return `# Pull Request Diff: ${repo}#${number}\n\n_Empty diff._\n`
  return `# Pull Request Diff: ${repo}#${number}\n\n\`\`\`diff\n${trimmed}\n\`\`\`\n`
}

function capContent(content: string): string {
  const total = Buffer.byteLength(content, 'utf8')
  if (total <= MAX_CONTENT_BYTES) return content
  let end = Math.floor((content.length * MAX_CONTENT_BYTES) / total)
  while (end > 0 && Buffer.byteLength(content.slice(0, end), 'utf8') > MAX_CONTENT_BYTES) {
    end -= 64
  }
  return `${content.slice(0, Math.max(end, 0)).replace(/\s+$/, '')}\n\n[Output truncated: exceeded the ${Math.round(MAX_CONTENT_BYTES / 1024)}KB limit. Narrow the request or run gh directly for the full output.]`
}

function createGhResolver(opts?: GhResolverOpts): GhResolvers {
  const exec = makeRunner(opts?.exec ?? defaultExec)
  const fetchJson = opts?.fetchJson ?? makeGhJsonFetch(exec)
  const repoTtl = opts?.defaultRepoTtlMs ?? DEFAULT_REPO_TTL_MS
  const repoCache = new Map<string, { repo: string; expires: number }>()

  const defaultRepo = async (cwd: string): Promise<string> => {
    const hit = repoCache.get(cwd)
    if (hit && hit.expires > Date.now()) return hit.repo
    const data = (await fetchJson(['repo', 'view', '--json', 'nameWithOwner'], cwd)) as {
      nameWithOwner?: unknown
    }
    const repo =
      data && typeof data === 'object' ? stringOrUndefined(data.nameWithOwner) : undefined
    if (!repo) throw new Error('gh repo view returned no nameWithOwner')
    repoCache.set(cwd, { repo, expires: Date.now() + repoTtl })
    return repo
  }

  const resolveRepo = async (
    scheme: Scheme,
    parsed: ParsedGhUrl,
    ctx: URLResolveContext,
  ): Promise<string> => {
    if (parsed.repo) return parsed.repo
    try {
      return await defaultRepo(ctx.cwd)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(
        `${scheme}://${parsed.number}${parsed.diff ? '/diff' : ''} could not resolve the default repo from ${ctx.cwd}: ${message}\nUse ${scheme}://<owner>/<repo>/${parsed.number} instead.`,
      )
    }
  }

  const resolveOne = async (
    scheme: Scheme,
    url: string,
    ctx: URLResolveContext,
  ): Promise<string> => {
    const parsed = parseGhUrl(url, scheme)
    const repo = await resolveRepo(scheme, parsed, ctx)
    if (parsed.diff) {
      const { stdout } = await exec(['pr', 'diff', String(parsed.number), '--repo', repo], ctx.cwd)
      return capContent(renderDiff(repo, parsed.number, stdout))
    }
    const fields = scheme === 'issue' ? ISSUE_FIELDS : PR_FIELDS
    const data = await fetchJson(
      [scheme, 'view', String(parsed.number), '--repo', repo, '--json', fields.join(',')],
      ctx.cwd,
    )
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`gh ${scheme} view #${parsed.number}: unexpected output shape`)
    }
    const item = data as Record<string, unknown>
    const rendered = scheme === 'issue' ? renderIssue(repo, item) : renderPr(repo, item)
    return capContent(rendered)
  }

  return {
    issueResolver: {
      scheme: 'issue',
      resolve: (url, ctx) => resolveOne('issue', url, ctx),
    },
    prResolver: {
      scheme: 'pr',
      resolve: (url, ctx) => resolveOne('pr', url, ctx),
    },
  }
}

export type {
  FetchJsonFn,
  GhExecFn,
  GhExecResult,
  GhResolverOpts,
  GhResolvers,
  ParsedGhUrl,
  Scheme,
}
export { createGhResolver }
