import { existsSync } from 'node:fs'
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { type Context, Hono } from 'hono'
import trash from 'trash'
import { createSummarizerWithFallback } from '../../core/compact.js'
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

/** 二进制嗅探：NUL 字节出现在文件开头 8 KiB 内，或整段不是合法 UTF-8。
 *
 *  读取接口此前一律 `readFile(resolved, 'utf-8')`——任何扩展名都按文本解码，
 *  .zip/.woff2/.wasm/.db 之类解码成一片 U+FFFD 后照样进前端编辑器；用户敲一个字
 *  点保存，PUT 就用文本把原文件 truncate 重写一遍，原字节不可恢复（实测 4096B 的
 *  zip 被写成 7476B 的 U+FFFD 文本）。这里在字节层把「不是文本」说清楚，别让前端
 *  拿乱码当可编辑内容。
 *
 *  判据与 git 的文本检测同族（NUL 快速通道 + UTF-8 合法性）。合法性必须按**整段**
 *  判定：只看前 8 KiB 会在多字节字符被切断处误报成二进制。
 */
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

/** 递归搜索时跳过的目录：以 shared IGNORED_DIR_NAMES 为基（glob/grep 遍历与
 *  目录搜索同源），叠加文件搜索场景的额外构建/缓存产物（P3：大仓库每击键全量
 *  walk 时这些目录拖垮延迟）。点开头目录策略与 filesystem.ts 的 searchDirectories
 *  不同：文件搜索保留 .vscode/.github 等可被 @ 引用的点目录，目录搜索跳过全部
 *  点开头目录——这是两个端点的产品口径差异，不是遗漏。 */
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

/** P3-14：递归收集的结果上限——大仓库无上限返回会拖垮前端渲染。 */
const SEARCH_MAX_RESULTS = 5000

/** 递归收集文件列表（用于搜索）。P3：深度上限 5 → 8，深层文件此前搜不到。
 *  P3-14：达结果上限即停止遍历，防大仓库全量 walk。 */
async function collectFiles(
  dir: string,
  basePath: string,
  maxDepth = 8,
  budget = SEARCH_MAX_RESULTS,
): Promise<SearchResult[]> {
  // maxDepth 语义：能列举条目的调用层级。`maxDepth < 0` 会放 maxDepth=0 的
  // 调用进来多收集一层（上限 8 时第 9 层的文件/目录仍被搜到）——守卫与
  // 「深度上限」契约差一层。maxDepth <= 0 使收集层数恰为声明的上限：
  // 首次调用 maxDepth=D 列举第 1 层，递归递减，第 D 层之后不再列举。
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

/** P3：.gitignore 追加条目的白名单式校验。suggestions 源自 LLM 输出并经前端
 *  「批准」回传——服务端兜底拒绝换行注入（一条变多条）、全局通配（`*` 直接
 *  忽略整个仓库）与超长/超量条目。合法返回规范化的 trim 后数组，非法返回 null。 */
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

/** P2 修复：提交信息统一校验（三种模式同口径）。
 *  合法返回 trim 后文本；非法返回判别原因。此前仅 force 模式校验长度/单行，
 *  默认模式（LLM 生成）可把多行/超长 message 原样写入仓库历史。 */
type CommitMessageCheck =
  | { ok: true; message: string }
  | { ok: false; reason: 'EMPTY' | 'TOO_LONG' | 'MULTILINE' }

function checkCommitMessage(raw: unknown): CommitMessageCheck {
  if (typeof raw !== 'string') return { ok: false, reason: 'EMPTY' }
  const message = raw.trim()
  if (!message) return { ok: false, reason: 'EMPTY' }
  if (message.length > 500) return { ok: false, reason: 'TOO_LONG' }
  if (/[\r\n]/.test(message)) return { ok: false, reason: 'MULTILINE' }
  return { ok: true, message }
}

/** force/append-ignore 模式的 message 校验错误码映射（保持既有 API 契约）。 */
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

/** git-commit 三模式（force/append-ignore/默认）共同的提交尾部：performGitCommit
 *  失败 → 500 COMMIT_FAILED；成功 → committed:true 响应。三分支此前各持一份
 *  逐字同形的尾部样板，差异仅在 message 的来源。 */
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

/** 子 app 变量注入：中间件解析工作区根后放入 context，handler 经 c.get 取得
 *  （auth.ts 同款模式）——免去每个 handler 重复的 resolveWorkspaceRoot 三行样板。 */
type FilesEnv = { Variables: { workspaceRoot: string } }

function createFilesRoute(ctx: ServerContext): Hono<FilesEnv> {
  const app = new Hono<FilesEnv>()

  /**
   * 从请求 URL 提取工作区相对文件路径（逐段 decodeURIComponent）。
   *
   * 不能直接用 Hono 的 `c.req.path`：它经 `decodeURI`，只解码非 reserved 转义，
   * `? # : @ & = + $ , ;` 的转义被原样保留。客户端 encodeURIComponent 后
   * `a%3Fb.txt` 在服务端永远对不上磁盘上的 `a?b.txt`——读取 404，写入/删除更会
   * 落到另一个字面名为 `a%3Fb.txt` 的幽灵文件（界面报成功、用户改动丢失）。
   * 基于原始 URL 逐段解码（而非整串解码）保证 `%2F` 不会拆出新的路径层级。
   * 非法转义（`%zz` 等）返回 null，由调用方转 400。
   */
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

  /** 工作区根解析（全组中间件）：query 带 projectId 时取对应项目 worktree
   *  （项目不存在 → 404 原样返回），否则回退 ctx.cwd（向后兼容）。
   *  此前每个 handler 各持一份 resolveWorkspaceRoot + 'response' 分支样板。 */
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

  /** extractFilePath + safeResolve 的合并守卫：非法 URL 转义 → 400；解析结果
   *  越出工作区 → 403。GET/PUT/DELETE /* 各持一份的三行样板收敛于此。 */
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

  // git 状态：返回 path → 状态分类 的映射（非 git 返回空对象）
  app.get('/git-status', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json(getGitStatus(root) ?? {})
  })

  // 当前分支名（非 git 仓库返回 null）
  app.get('/git-branch', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json({ branch: getGitBranch(root) })
  })

  // 最后一次提交信息（供分支名 hover tooltip）。非 git 仓库或无提交返回 commit null。
  app.get('/git-last-commit', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json({ commit: getGitLastCommit(root) })
  })

  // 一键提交：用 LLM 生成 commit message + 检查可疑文件，支持 force/append-ignore 模式
  app.post('/git-commit', async (c) => {
    const root = c.get('workspaceRoot')
    const summary = getGitDiffSummary(root)
    if (!summary) {
      return apiError(c, 400, 'NO_CHANGES', 'No changes to commit')
    }

    // 可选 body：mode / message / suggestions
    const parsedBody = await readJsonObject(c)
    if (!parsedBody.ok) return parsedBody.response
    const body = parsedBody.body as { mode?: string; message?: string; suggestions?: string[] }

    // --- mode: force — 跳过检查，用传入 message 直接提交 ---
    if (body.mode === 'force') {
      const check = checkCommitMessage(body.message)
      if (!check.ok) return rejectCommitMessage(c, check.reason, 'force')
      return commitAndRespond(c, root, check.message, summary)
    }

    // --- mode: append-ignore — 追加 .gitignore 后提交 ---
    if (body.mode === 'append-ignore') {
      const check = checkCommitMessage(body.message)
      if (!check.ok) return rejectCommitMessage(c, check.reason, 'append-ignore')
      // P3：suggestions 服务端白名单校验（换行注入/全局通配/超量直接 400）。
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

    // --- 默认模式：LLM 生成 message + 检查可疑文件 ---
    // P1-1：commitModel/defaultProvider 按项目配置解析（此前一律用服务启动目录配置）。
    // 项目级 provider 注册表（项目配置的 provider 才能路由）：无项目 id 不缓存，
    // 每次现建（git-commit 是低频端点）。
    const { config: projectConfig, registry: projectRegistry } = resolveSessionScope(ctx, {
      cwd: root,
      buildWithoutKey: true,
    })
    const cm = projectConfig.commitModel
    const provider = cm?.provider ?? projectConfig.defaultProvider
    const model = cm?.model ?? projectConfig.defaultModel
    const prompt = `Based on the following git diff, generate a concise commit message in conventional-commits format (e.g. "feat: add login page").

ALSO review the changed/new files: are any of them files that SHOULD be in .gitignore but are currently missing? (e.g. secrets, .env, build output, dependencies, temp files, large binaries)

Reply as JSON ONLY:
{"message": "<commit message>", "ignoreSuggestions": ["<path>", ...]}

If no files need ignoring, return an empty array for ignoreSuggestions.

${headChars(summary.diff, 8000)}`

    let raw: string
    try {
      // createSummarizer + buildFallbackChain 组合收敛在 createSummarizerWithFallback
      //（与 session.ts POST /:id/compact 同一份构造骨架；此处额外限 maxTokens）。
      // 提交信息生成没有会话归属：只进全局预算口径（项目预算不含本次调用）。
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
    // LLM 返回可能含 markdown 代码块包裹，去掉
    raw = raw
      .replace(/^```[a-z]*\n?/m, '')
      .replace(/\n?```$/m, '')
      .trim()

    // JSON 解析（fail-closed：无法解析 → 报错阻断，不提交）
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
    // P2 修复：与 force 模式同口径校验（长度/单行）——LLM 生成物同样不得
    // 把多行/超长内容写入仓库历史。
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

    // LLM 检测到可疑文件 → 阻断提交，返回供前端审查
    if (suggestions.length > 0) {
      return c.json({ needsReview: true, message: check.message, suggestions })
    }

    // 无可疑文件 → 直接提交
    return commitAndRespond(c, root, check.message, summary)
  })

  // 列出本地分支（非 git 仓库返回空数组）
  app.get('/git-branches', async (c) => {
    const root = c.get('workspaceRoot')
    return c.json({ branches: listGitBranches(root) ?? [] })
  })

  // 切换分支（git checkout）
  app.post('/git-checkout', async (c) => {
    const root = c.get('workspaceRoot')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    // branch 必须是非空字符串：数字此前经 as 断言进 spawnSync 参数抛
    // ERR_INVALID_ARG_TYPE → 500。
    const branch = typeof parsed.body.branch === 'string' ? parsed.body.branch : ''
    if (!branch) return apiError(c, 400, 'BAD_REQUEST', 'branch is required')
    // 分支名合法性在入口显式 400：以 `-` 开头的名字会被 git 当作**选项**解释
    //（`git checkout -B<name>` 静默重置分支指针、`--detach` 让 HEAD 脱离分支），
    // 且这类输入属客户端错误而非服务端故障（resolve 层同样兜底拒绝）。
    if (!isValidBranchName(branch)) {
      return apiError(c, 400, 'INVALID_BRANCH', `非法分支名：${branch}`)
    }
    const result = checkoutGitBranch(root, branch)
    if ('error' in result) {
      return apiError(c, 500, 'CHECKOUT_FAILED', result.error)
    }
    return c.json({ branch: result.branch })
  })

  // 创建并切换到新分支（git checkout -b）
  app.post('/git-branch-create', async (c) => {
    const root = c.get('workspaceRoot')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const name = typeof parsed.body.name === 'string' ? parsed.body.name : ''
    if (!name) return apiError(c, 400, 'BAD_REQUEST', 'name is required')
    // 与 /git-checkout 同口径：非法分支名（含以 `-` 开头）显式 400，
    // 不透出 git 的 stderr（那是输入非法而非 git 故障）。
    if (!isValidBranchName(name)) {
      return apiError(c, 400, 'INVALID_BRANCH', `非法分支名：${name}`)
    }
    const result = createGitBranch(root, name)
    if ('error' in result) {
      return apiError(c, 500, 'BRANCH_CREATE_FAILED', result.error)
    }
    return c.json({ branch: result.branch })
  })

  // 列出目录
  // projectId 指定时按对应项目 worktree 列出，否则回退 ctx.cwd（向后兼容）。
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
      // git check-ignore：只检查当前目录直接子项，标记被忽略的文件/目录（灰显用）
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

  // 搜索文件名
  // projectId 指定时按对应项目 worktree 搜索，否则回退 ctx.cwd（向后兼容）。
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
      // 子串零命中时子序列兜底（oh-my-pi @ 补全的模糊发现口径）：`rendr` 也能
      // 找到 render.ts。仅兜底——有子串命中时结果集与旧契约完全一致。
      matched = hit((p) => subsequenceMatch(lower, p))
    }
    return c.json(matched)
  })

  // 读取文件
  // projectId 指定时按对应项目 worktree 解析，否则回退 ctx.cwd（向后兼容）。
  app.get('/*', async (c) => {
    const file = resolveWorkspaceFile(c, extractFilePath(c))
    if (file instanceof Response) return file
    const { path, resolved } = file
    // /raw 后缀是媒体预览的协议标记，但仅当「完整路径不存在」时才按 raw 模式
    // 解释——真实存在的 .../raw 文件按普通文件字面读取。此前纯后缀判定优先，
    // 名为 raw 的文件（data/raw 等）恒被误判为 raw 模式，去后缀父路径必为目录
    // （readFile 抛 EISDIR → 404），该文件永远读不到。
    const raw = path.endsWith('/raw') && !existsSync(resolved)
    const filePath = raw ? path.slice(0, -'/raw'.length) : path
    // filePath 是 path 的父路径：helper 已证明 path 位于工作区内，父路径的
    // safeResolve 不可能越界，判空仅为类型收窄。
    const target = raw ? safeResolve(c.get('workspaceRoot'), filePath) : resolved
    if (!target) {
      return apiError(c, 403, 'FORBIDDEN', 'Path outside workspace')
    }
    try {
      if (raw) {
        const buf = await readFile(target)
        // P2 加固：raw 同源直出，nosniff 防「工作区内 html/svg 被浏览器当
        // 活动文档执行」的同源 XSS 面；html 已改 octet-stream（见 contentTypeFor），
        // svg 保留 image/svg+xml 供 <img> 预览（img 上下文中不执行脚本），
        // 仅对 svg 附加沙箱 CSP 兜底「直接导航打开」场景。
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
      // 二进制不按文本返回：前端拿到的每一段乱码都可能原样写回磁盘。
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

  // 写入文件
  // projectId 指定时按对应项目 worktree 解析，否则回退 ctx.cwd（向后兼容）。
  app.put('/*', async (c) => {
    const file = resolveWorkspaceFile(c, extractFilePath(c))
    if (file instanceof Response) return file
    const { path, resolved } = file
    // P3-14：content 必须是字符串（此前 undefined/非字符串 → writeFile 抛
    // 类型错误 → 500）；空串合法（清空文件）；超大写入给出明确错误而非 OOM。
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

  // 删除文件/目录（移入系统回收站）
  // projectId 指定时按对应项目 worktree 解析，否则回退 ctx.cwd（向后兼容）。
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
