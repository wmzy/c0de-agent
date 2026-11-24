// src/shared/permission-rules.ts
// 参数级权限规则（config.permission.rules）：把「按工具名全放/全问」细化到
// 输入内容——bash 命令前缀、文件路径 glob。使用方：
//  - server 的交互式 checker（Web 确认弹窗渠道）
//  - CLI 的非交互 checker（chat/acp：allow 规则替代 -y/--allow 的粗粒度）
// 优先级：显式 deny（工具级 deny / alwaysDeny / deny 规则）> allow 规则 >
// 会话「始终允许」> 工具声明等级 > 会话 auto 模式。deny 永远赢。

import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { PermissionRule } from './types/config.js'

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

/** 路径类工具的输入字段（write/edit/read 用 path；兼容历史/外部工具的常见别名）。 */
function pathOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const r = input as { path?: unknown; file_path?: unknown; filePath?: unknown }
  for (const v of [r.path, r.file_path, r.filePath]) {
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return undefined
}

/** 命令前缀按完整词边界匹配：`git` 命中 `git status`，不命中 `gitx`。 */
function matchesCommand(command: string, prefix: string): boolean {
  const p = prefix.trim()
  return command === p || command.startsWith(`${p} `) || command.startsWith(`${p}\t`)
}

function matchesPath(pattern: string, rawPath: string, cwd: string): boolean {
  const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath)
  const rel = relative(cwd, abs)
  const candidates = [
    abs.split(sep).join('/'),
    rel.split(sep).join('/'),
    pattern.startsWith('./') ? rel.split(sep).join('/') : '',
  ].filter((s) => s !== '')
  const re = globToRegExp(pattern.replace(/^\.\//, ''))
  return candidates.some((c) => re.test(c))
}

/** 单条规则是否命中（未声明任何匹配器 = 整工具规则）。 */
function ruleMatches(rule: PermissionRule, toolName: string, input: unknown, cwd: string): boolean {
  if (rule.tool !== '*' && rule.tool !== toolName) return false
  const hasCommand = rule.commandPrefix !== undefined
  const hasPath = rule.pathGlob !== undefined
  if (!hasCommand && !hasPath) return true
  const command = hasCommand ? commandOf(input) : undefined
  const path = hasPath ? pathOf(input) : undefined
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
  // 声明了匹配器但入参缺该字段 → 不命中（宁可回退到交互确认，不可误放行）。
  if (
    hasCommand &&
    (command === undefined || !rule.commandPrefix?.some((p) => matchesCommand(command, p)))
  ) {
    return false
  }
  if (hasPath && (path === undefined || !rule.pathGlob?.some((g) => matchesPath(g, path, cwd)))) {
    return false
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
  let allowed = false
  for (const rule of rules) {
    if (!ruleMatches(rule, toolName, input, cwd)) continue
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
