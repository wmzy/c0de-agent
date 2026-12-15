// src/shared/permission-rules.ts
// 参数级权限规则（config.permission.rules）：把「按工具名全放/全问」细化到
// 输入内容——bash 命令前缀、文件路径 glob。使用方：
//  - server 的交互式 checker（Web 确认弹窗渠道）
//  - CLI 的非交互 checker（chat/acp：allow 规则替代 -y/--allow 的粗粒度）
// 优先级：显式 deny（工具级 deny / alwaysDeny / deny 规则）> allow 规则 >
// 会话「始终允许」> 工具声明等级 > 会话 auto 模式。deny 永远赢。

import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { PermissionRule } from './types/config.js'
import { realpathOfNearestExisting } from './utils/path.js'

type RuleDecision = 'allow' | 'deny' | null

/** 防御性归一化：项目配置来自 JSON，字段可能漂移。 */
export function normalizePermissionRules(raw: unknown): PermissionRule[] {
  if (!Array.isArray(raw)) return []
  const out: PermissionRule[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const r = item as {
      tool?: unknown
      action?: unknown
      commandPrefix?: unknown
      pathGlob?: unknown
    }
    if (typeof r.tool !== 'string' || r.tool === '') continue
    if (r.action !== 'allow' && r.action !== 'deny') continue
    const hasMatcherKeys = 'commandPrefix' in r || 'pathGlob' in r
    const commandPrefix = Array.isArray(r.commandPrefix)
      ? r.commandPrefix
          .filter((p): p is string => typeof p === 'string' && p.trim() !== '')
          .map((p) => p.trim())
      : []
    const pathGlob = Array.isArray(r.pathGlob)
      ? r.pathGlob
          .filter((g): g is string => typeof g === 'string' && g.trim() !== '')
          .map((g) => g.trim())
      : []
    // 声明了匹配器但全部非法/为空 → 跳过。绝不能退化成「无条件匹配」——
    // 那会把一条写坏的 allow 规则变成整工具免确认。
    if (hasMatcherKeys && commandPrefix.length === 0 && pathGlob.length === 0) continue
    out.push({
      tool: r.tool,
      action: r.action,
      ...(commandPrefix.length > 0 ? { commandPrefix } : {}),
      ...(pathGlob.length > 0 ? { pathGlob } : {}),
    })
  }
  return out
}

/** glob → RegExp：支持 `*`（段内）、`**`（跨段）、`?`；`**\/` 匹配 0 层与多层目录。 */
export function globToRegExp(pattern: string): RegExp {
  let re = '^'
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          re += '(?:[^/]+/)*'
          i += 2
        } else {
          re += '.*'
          i += 1
        }
      } else {
        re += '[^/]*'
      }
    } else if (c === '?') {
      re += '[^/]'
    } else if (c === '/') {
      re += '/'
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`${re}$`)
}

function commandOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const cmd = (input as { command?: unknown }).command
  return typeof cmd === 'string' && cmd.trim() !== '' ? cmd.trim() : undefined
}

/** 路径类工具的输入字段（write/edit/read 用 path；lsp_rename 等用 file；兼容历史/外部工具的常见别名）。 */
function pathOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const r = input as { path?: unknown; file_path?: unknown; filePath?: unknown; file?: unknown }
  for (const v of [r.path, r.file_path, r.filePath, r.file]) {
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return undefined
}

/** bash 的 env 参数是否构成非空环境注入（空对象 {} 无实际注入，不算）。 */
function hasEnvOverride(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false
  const env = (input as { env?: unknown }).env
  if (env === undefined || env === null) return false
  if (typeof env !== 'object') return true
  return Object.keys(env).length > 0
}

/** 命令前缀按完整词边界匹配：`git` 命中 `git status`，不命中 `gitx`。 */
function matchesCommand(command: string, prefix: string): boolean {
  const p = prefix.trim()
  return command === p || command.startsWith(`${p} `) || command.startsWith(`${p}\t`)
}

/** 路径在某一视角下的形态：绝对路径 + cwd 相对路径（统一 POSIX 分隔符）。 */
type PathView = { abs: string; rel: string }

/** 词法视图（纯 resolve/relative；不触碰文件系统）。 */
function lexicalView(abs: string, cwd: string): PathView {
  return { abs: abs.split(sep).join('/'), rel: relative(cwd, abs).split(sep).join('/') }
}

/** glob 的书写形态：原样 + 绝对 glob 的 realpath 形态（用户按符号链接词法路径
 *  写绝对 glob 时，真实路径视角仍能命中；真实路径口径见 utils/path.ts
 *  realpathOfNearestExisting，与工具路径防逃逸同源）。 */
function globForms(glob: string): string[] {
  if (!isAbsolute(glob)) return [glob]
  const real = realpathOfNearestExisting(glob)
  return real === glob ? [glob] : [glob, real]
}

/** glob 是否命中某视角（绝对 glob 比绝对路径，相对 glob 比相对路径）。 */
function viewMatches(glob: string, view: PathView): boolean {
  const re = globToRegExp(glob.replace(/^\.\//, ''))
  return (view.abs !== '' && re.test(view.abs)) || (view.rel !== '' && re.test(view.rel))
}

/** symlink 安全判定：同一文件可经 symlink 有多个名字，deny 取两视角并集
 *  （任一名命中即拒绝——否则 `x -> .env` 让 `.env*` 的 deny 被 `write x` 绕过）；
 *  allow 要求词法视角与真实视角都命中（真实落点在 glob 之外时不放行，否则
 *  `src/docs -> ../docs` 借 `src/**` 免确认写到 glob 之外）。 */
function matchesPath(
  glob: string,
  views: { lexical: PathView; real: PathView },
  action: 'allow' | 'deny',
): boolean {
  const inReal = globForms(glob).some((g) => viewMatches(g, views.real))
  if (action === 'deny') return inReal || viewMatches(glob, views.lexical)
  return inReal && viewMatches(glob, views.lexical)
}

/** 单条规则是否命中（未声明任何匹配器 = 整工具规则）。pathViews 由调用方惰性
 *  求值一次（realpath 有 fs 开销；同一输入的路径解析在 N 条规则间共用）。 */
function ruleMatches(
  rule: PermissionRule,
  toolName: string,
  input: unknown,
  pathViews: () => { lexical: PathView; real: PathView } | null,
): boolean {
  if (rule.tool !== '*' && rule.tool !== toolName) return false
  const hasCommand = rule.commandPrefix !== undefined
  const hasPath = rule.pathGlob !== undefined
  if (!hasCommand && !hasPath) return true
  const command = hasCommand ? commandOf(input) : undefined
  // allow 规则不做 shell 解析：命令里出现链式/重定向元字符（`; && || | ` $( > < 换行`）
  // 一律不命中，退回交互确认——否则 `git status && rm -rf /` 这类命令会借前缀
  // 匹配整体免确认。deny 规则照常匹配（收紧方向不设限）。
  if (
    hasCommand &&
    rule.action === 'allow' &&
    command !== undefined &&
    /[;&|`<>\n]|\$\(/.test(command)
  ) {
    return false
  }
  // env 注入是前缀之外的行为：BASH_ENV（bash 启动即 source）、LD_PRELOAD、
  // PATH（换掉 git/gh 等可执行文件）、GIT_CONFIG_*（注入 core.sshCommand 等）
  // 都能让「命中前缀的命令」执行仓库自带代码。非空 env 一律不命中 allow 规则；
  // deny 规则不受限（收紧方向不设限），空对象 {} 无实际注入、照常匹配。
  if (hasCommand && rule.action === 'allow' && hasEnvOverride(input)) return false
  // 声明了匹配器但入参缺该字段 → 不命中（宁可回退到交互确认，不可误放行）。
  if (
    hasCommand &&
    (command === undefined || !rule.commandPrefix?.some((p) => matchesCommand(command, p)))
  ) {
    return false
  }
  if (hasPath) {
    const views = pathViews()
    if (views === null || !rule.pathGlob?.some((g) => matchesPath(g, views, rule.action))) {
      return false
    }
  }
  return true
}

/** 计算规则结论：deny 规则优先于 allow；无命中返回 null（继续走常规判定）。 */
export function matchPermissionRules(
  rawRules: unknown,
  toolName: string,
  input: unknown,
  cwd: string,
): RuleDecision {
  const rules = normalizePermissionRules(rawRules)
  if (rules.length === 0) return null
  // 路径双视角惰性求值一次：词法（resolve/relative）+ 真实（realpath 最近已存在
  // 祖先），同一次判定内所有 pathGlob 规则共用。输入无路径字段 → null。
  let cached: { lexical: PathView; real: PathView } | null | undefined
  const pathViews = () => {
    if (cached !== undefined) return cached
    const rawPath = pathOf(input)
    cached = null
    if (rawPath !== undefined) {
      const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath)
      cached = {
        lexical: lexicalView(abs, cwd),
        real: lexicalView(realpathOfNearestExisting(abs), realpathOfNearestExisting(cwd)),
      }
    }
    return cached
  }
  let allowed = false
  for (const rule of rules) {
    if (!ruleMatches(rule, toolName, input, pathViews)) continue
    if (rule.action === 'deny') return 'deny'
    allowed = true
  }
  return allowed ? 'allow' : null
}

/** 单条规则的展示文案（信任风险清单 / 诊断用）。 */
export function describePermissionRule(rule: PermissionRule): string {
  const parts: string[] = []
  if (rule.commandPrefix?.length) parts.push(`命令前缀 ${rule.commandPrefix.join(' | ')}`)
  if (rule.pathGlob?.length) parts.push(`路径 ${rule.pathGlob.join(' | ')}`)
  return `${rule.tool}${parts.length > 0 ? `（${parts.join('，')}）` : ''}`
}

export type { RuleDecision }
