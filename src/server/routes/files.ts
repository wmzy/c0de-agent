import { existsSync } from 'node:fs'
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { type Context, Hono } from 'hono'
import trash from 'trash'
import { createSummarizerWithFallback } from '../../core/compact.js'
import { resolveRoleModel } from '../../core/model-roles.js'
import { createLlmUsageListener } from '../../core/side-usage.js'
import {
  appendToGitignore,
  checkIgnored,
  checkoutGitBranch,
  createGitBranch,
  getGitBranch,
  getGitDiffSummary,
  getGitLastCommit,
  getGitStatus,
  isValidBranchName,
  listGitBranches,
  performGitCommit,
} from '../../project/resolve.js'
import { IGNORED_DIR_NAMES } from '../../shared/utils/path.js'
import { errorMessage, headChars, subsequenceMatch } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404 } from '../util/project-guard.js'
import { safeResolve } from '../util/safe-path.js'
import { resolveSessionScope } from '../util/session-scope.js'

function looksBinary(buf: Buffer): boolean {
  if (buf.subarray(0, 8192).includes(0)) return true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return false
  } catch {
    return true
  }
}

type FileEntry = {
  name: string
  type: 'file' | 'directory'
  ignored?: boolean
}

type SearchResult = {
  path: string
  type: 'file' | 'directory'
}

const SEARCH_SKIP_DIRS = new Set([
  ...IGNORED_DIR_NAMES,
  'coverage',
  '.nuxt',
  '.parcel-cache',
  '.vite',
  'target',
  'vendor',
  '__pycache__',
])

const SEARCH_MAX_RESULTS = 5000

async function collectFiles(
  dir: string,
  basePath: string,
  maxDepth = 8,
  budget = SEARCH_MAX_RESULTS,
): Promise<SearchResult[]> {
  if (maxDepth <= 0 || budget <= 0) return []
  const results: SearchResult[] = []
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  for (const entry of entries) {
    if (results.length >= budget) break
    if (entry.isDirectory() && SEARCH_SKIP_DIRS.has(entry.name)) continue
    const fullPath = join(dir, entry.name)
    const relPath = relative(basePath, fullPath)
    if (entry.isDirectory()) {
      results.push({ path: relPath, type: 'directory' })
      const rest = await collectFiles(fullPath, basePath, maxDepth - 1, budget - results.length)
      results.push(...rest)
    } else {
      results.push({ path: relPath, type: 'file' })
    }
  }
  return results
}

function contentTypeFor(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    webp: 'image/webp',
    pdf: 'application/pdf',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    flac: 'audio/flac',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    json: 'application/json; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    ts: 'text/plain; charset=utf-8',
    js: 'text/plain; charset=utf-8',
  }
  return map[ext] ?? 'application/octet-stream'
}

function sanitizeIgnoreSuggestions(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  if (raw.length === 0 || raw.length > 100) return null
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') return null
    const p = item.trim()
    if (p.length === 0 || p.length > 200) return null
    if (p.includes('\n') || p.includes('\r')) return null
    if (p === '*' || p === '/*' || p === '/') return null
    out.push(p)
  }
  return out.length > 0 ? out : null
}

type CommitMessageCheck =
  { ok: true; message: string } | { ok: false; reason: 'EMPTY' | 'TOO_LONG' | 'MULTILINE' }

function checkCommitMessage(raw: unknown): CommitMessageCheck {
  if (typeof raw !== 'string') return { ok: false, reason: 'EMPTY' }
  const message = raw.trim()
  if (!message) return { ok: false, reason: 'EMPTY' }
  if (message.length > 500) return { ok: false, reason: 'TOO_LONG' }
  if (/[\r\n]/.test(message)) return { ok: false, reason: 'MULTILINE' }
  return { ok: true, message }
}

function rejectCommitMessage(
  c: import('hono').Context,
  reason: 'EMPTY' | 'TOO_LONG' | 'MULTILINE',
  mode: string,
): Response {
  if (reason === 'EMPTY') {
    return apiError(c, 400, 'MISSING_MESSAGE', `mode=${mode} requires a message`)
  }
  if (reason === 'TOO_LONG') {
    return apiError(c, 400, 'MESSAGE_TOO_LONG', 'commit message must be at most 500 characters')
  }
  return apiError(c, 400, 'BAD_REQUEST', 'commit message must be a single line')
}

function commitAndRespond(
  c: import('hono').Context,
  root: string,
  message: string,
  summary: { fileCount: number },
): Response {
  const result = performGitCommit(root, message)
  if ('error' in result) {
    return apiError(c, 500, 'COMMIT_FAILED', result.error)
  }
  return c.json({
    committed: true,
    message,
    hash: result.hash,
    fileCount: summary.fileCount,
  })
}

type FilesEnv = { Variables: { workspaceRoot: string } }

function createFilesRoute(ctx: ServerContext): Hono<FilesEnv> {
  const app = new Hono<FilesEnv>()

  const extractFilePath = (c: Context<FilesEnv>): string | null => {
    try {
      return new URL(c.req.url).pathname
        .replace(/^\/api\/files\/?/, '')
        .replace(/^\/+/, '')
        .split('/')
        .map((segment) => decodeURIComponent(segment))
        .join('/')
    } catch {
      return null
    }
  }

  app.use('*', async (c, next) => {
    const projectId = c.req.query('projectId')
    if (!projectId) {
      c.set('workspaceRoot', ctx.cwd)
      await next()
      return
    }
    const target = await getProjectOr404(ctx.db, c, projectId)
    if (!target.ok) return target.response
    c.set('workspaceRoot', target.project.worktree)
    await next()
  })

  const resolveWorkspaceFile = (
    c: Context<FilesEnv>,
    path: string | null,
  ): { path: string; resolved: string } | Response => {
    if (path === null) {
      return apiError(c, 400, 'BAD_REQUEST', '非法的 URL 转义序列')
    }
    const resolved = safeResolve(c.get('workspaceRoot'), path)
    if (!resolved) {
      return apiError(c, 403, 'FORBIDDEN', 'Path outside workspace')
    }
    return { path, resolved }
  }

  app.get('/git-status', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json(getGitStatus(root) ?? {})
  })

  app.get('/git-branch', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json({ branch: getGitBranch(root) })
  })

  app.get('/git-last-commit', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json({ commit: getGitLastCommit(root) })
  })

  app.post('/git-commit', async (c) => {
    const root = c.get('workspaceRoot')
    const summary = getGitDiffSummary(root)
    if (!summary) {
      return apiError(c, 400, 'NO_CHANGES', 'No changes to commit')
    }

    const parsedBody = await readJsonObject(c)
    if (!parsedBody.ok) return parsedBody.response
    const body = parsedBody.body as { mode?: string; message?: string; suggestions?: string[] }

    if (body.mode === 'force') {
      const check = checkCommitMessage(body.message)
      if (!check.ok) return rejectCommitMessage(c, check.reason, 'force')
      return commitAndRespond(c, root, check.message, summary)
    }

    if (body.mode === 'append-ignore') {
      const check = checkCommitMessage(body.message)
      if (!check.ok) return rejectCommitMessage(c, check.reason, 'append-ignore')
      const suggestions = sanitizeIgnoreSuggestions(body.suggestions)
      if (!suggestions) {
        return apiError(
          c,
          400,
          'INVALID_SUGGESTIONS',
          'mode=append-ignore requires valid suggestions (non-empty paths, no newlines, no global wildcards)',
        )
      }
      appendToGitignore(root, suggestions)
      return commitAndRespond(c, root, check.message, summary)
    }

    const { config: projectConfig, registry: projectRegistry } = resolveSessionScope(ctx, {
      cwd: root,
      buildWithoutKey: true,
    })
    const cm = projectConfig.commitModel
    const roleModel = resolveRoleModel(projectConfig, 'commit')
    const provider = cm?.provider ?? roleModel.provider
    const model = cm?.model ?? roleModel.model
    const prompt = `Based on the following git diff, generate a concise commit message in conventional-commits format (e.g. "feat: add login page").

ALSO review the changed/new files: are any of them files that SHOULD be in .gitignore but are currently missing? (e.g. secrets, .env, build output, dependencies, temp files, large binaries)

Reply as JSON ONLY:
{"message": "<commit message>", "ignoreSuggestions": ["<path>", ...]}

If no files need ignoring, return an empty array for ignoreSuggestions.

${headChars(summary.diff, 8000)}`

    let raw: string
    try {
      const onUsage = createLlmUsageListener({
        db: ctx.db,
        sessionId: null,
        projectId: null,
        registry: projectRegistry,
        domain: 'commit',
      })
      const summarizer = createSummarizerWithFallback(
        projectRegistry,
        projectConfig,
        provider,
        model,
        { maxTokens: 400, ...(onUsage ? { onUsage } : {}) },
      )
      raw = (await summarizer(prompt)).trim()
    } catch (err) {
      return apiError(
        c,
        502,
        'LLM_ERROR',
        `Failed to generate commit message: ${errorMessage(err)}`,
      )
    }
    raw = raw
      .replace(/^```[a-z]*\n?/m, '')
      .replace(/\n?```$/m, '')
      .trim()

    let parsed: { message?: string; ignoreSuggestions?: string[] }
    try {
      parsed = JSON.parse(raw)
    } catch {
      return apiError(
        c,
        502,
        'CHECK_PARSE_ERROR',
        'Commit ignore check failed: LLM returned unparseable response',
      )
    }

    const message = (parsed.message ?? '').trim()
    if (!message) {
      return apiError(c, 502, 'EMPTY_MESSAGE', 'LLM returned empty commit message')
    }
    const check = checkCommitMessage(message)
    if (!check.ok) {
      return apiError(
        c,
        502,
        'INVALID_LLM_MESSAGE',
        `LLM returned invalid commit message: ${check.reason === 'TOO_LONG' ? '超过 500 字符' : '包含换行'}`,
      )
    }

    const suggestions = Array.isArray(parsed.ignoreSuggestions) ? parsed.ignoreSuggestions : []

    if (suggestions.length > 0) {
      return c.json({ needsReview: true, message: check.message, suggestions })
    }

    return commitAndRespond(c, root, check.message, summary)
  })

  app.get('/git-branches', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json({ branches: listGitBranches(root) ?? [] })
  })

  app.post('/git-checkout', async (c) => {
    const root = c.get('workspaceRoot')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const branch = typeof parsed.body.branch === 'string' ? parsed.body.branch : ''
    if (!branch) return apiError(c, 400, 'BAD_REQUEST', 'branch is required')
    if (!isValidBranchName(branch)) {
      return apiError(c, 400, 'INVALID_BRANCH', `非法分支名：${branch}`)
    }
    const result = checkoutGitBranch(root, branch)
    if ('error' in result) {
      return apiError(c, 500, 'CHECKOUT_FAILED', result.error)
    }
    return c.json({ branch: result.branch })
  })

  app.post('/git-branch-create', async (c) => {
    const root = c.get('workspaceRoot')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const name = typeof parsed.body.name === 'string' ? parsed.body.name : ''
    if (!name) return apiError(c, 400, 'BAD_REQUEST', 'name is required')
    if (!isValidBranchName(name)) {
      return apiError(c, 400, 'INVALID_BRANCH', `非法分支名：${name}`)
    }
    const result = createGitBranch(root, name)
    if ('error' in result) {
      return apiError(c, 500, 'BRANCH_CREATE_FAILED', result.error)
    }
    return c.json({ branch: result.branch })
  })

  app.get('/', async (c) => {
    const queryPath = c.req.query('path') ?? '.'
    const root = c.get('workspaceRoot')
    const resolved = safeResolve(root, queryPath)
    if (!resolved) {
      return apiError(c, 403, 'FORBIDDEN', 'Path outside workspace')
    }
    try {
      const entries = await readdir(resolved, { withFileTypes: true })
      const sorted = entries
        .map((e) => ({
          name: e.name,
          type: (e.isDirectory() ? 'directory' : 'file') as 'file' | 'directory',
        }))
        .sort((a, b) => {
          if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
          return a.name.localeCompare(b.name)
        })
      const prefix = queryPath === '.' ? '' : `${queryPath}/`
      const checkPaths = sorted.map((e) => `${prefix}${e.name}`)
      const ignoredSet = checkIgnored(root, checkPaths)
      const result: FileEntry[] = sorted.map((e) => ({
        ...e,
        ...(ignoredSet.has(`${prefix}${e.name}`) ? { ignored: true } : {}),
      }))
      return c.json(result)
    } catch {
      return apiError(c, 404, 'NOT_FOUND', 'Directory not found')
    }
  })

  app.get('/search', async (c) => {
    const q = c.req.query('q')
    if (!q) {
      return apiError(c, 400, 'BAD_REQUEST', 'Query parameter q is required')
    }
    const root = c.get('workspaceRoot')
    const all = await collectFiles(root, root)
    const lower = q.toLowerCase()
    const lowerPaths = all.map((f) => f.path.toLowerCase())
    const hit = (pred: (lowerPath: string) => boolean) =>
      all.filter((_, i) => pred(lowerPaths[i] ?? ''))
    let matched = hit((p) => p.includes(lower))
    if (matched.length === 0) {
      matched = hit((p) => subsequenceMatch(lower, p))
    }
    return c.json(matched)
  })

  app.get('/*', async (c) => {
    const file = resolveWorkspaceFile(c, extractFilePath(c))
    if (file instanceof Response) return file
    const { path, resolved } = file
    const raw = path.endsWith('/raw') && !existsSync(resolved)
    const filePath = raw ? path.slice(0, -'/raw'.length) : path
    const target = raw ? safeResolve(c.get('workspaceRoot'), filePath) : resolved
    if (!target) {
      return apiError(c, 403, 'FORBIDDEN', 'Path outside workspace')
    }
    try {
      if (raw) {
        const buf = await readFile(target)
        const contentType = contentTypeFor(filePath)
        return c.body(buf, 200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...(contentType === 'image/svg+xml'
            ? {
                'Content-Security-Policy':
                  "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
              }
            : {}),
        })
      }
      const buf = await readFile(target)
      if (looksBinary(buf)) {
        return apiError(
          c,
          415,
          'BINARY_FILE',
          '这是二进制文件，不能以文本方式显示或编辑（需要查看请下载/用外部工具打开）',
        )
      }
      const content = buf.toString('utf-8')
      return c.json({ path, content })
    } catch {
      return apiError(c, 404, 'NOT_FOUND', 'File not found')
    }
  })

  app.put('/*', async (c) => {
    const file = resolveWorkspaceFile(c, extractFilePath(c))
    if (file instanceof Response) return file
    const { path, resolved } = file
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    if (typeof parsed.body.content !== 'string') {
      return apiError(c, 400, 'BAD_REQUEST', 'content must be a string')
    }
    const content = parsed.body.content
    const MAX_WRITE_BYTES = 20 * 1024 * 1024
    if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
      return apiError(c, 400, 'FILE_TOO_LARGE', '文件超过 20MB 上限，请用本地工具处理')
    }
    try {
      await mkdir(dirname(resolved), { recursive: true })
      await writeFile(resolved, content, 'utf-8')
      return c.json({ path, written: true })
    } catch (err) {
      return apiError(c, 500, 'WRITE_ERROR', `Failed to write file: ${errorMessage(err)}`)
    }
  })

  app.delete('/*', async (c) => {
    const file = resolveWorkspaceFile(c, extractFilePath(c))
    if (file instanceof Response) return file
    const { path, resolved } = file
    try {
      await access(resolved)
    } catch {
      return apiError(c, 404, 'NOT_FOUND', 'File not found')
    }
    try {
      await trash(resolved)
      return c.json({ path, trashed: true })
    } catch (err) {
      return apiError(c, 500, 'DELETE_ERROR', `Failed to delete file: ${errorMessage(err)}`)
    }
  })

  return app
}

export { createFilesRoute }
