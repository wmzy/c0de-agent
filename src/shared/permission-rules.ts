import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { PermissionRule } from './types/config.js'
import { realpathOfNearestExisting } from './utils/path.js'

type RuleDecision = 'allow' | 'deny' | null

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

function pathOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const r = input as { path?: unknown; file_path?: unknown; filePath?: unknown; file?: unknown }
  for (const v of [r.path, r.file_path, r.filePath, r.file]) {
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return undefined
}

function hasEnvOverride(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false
  const env = (input as { env?: unknown }).env
  if (env === undefined || env === null) return false
  if (typeof env !== 'object') return true
  return Object.keys(env).length > 0
}

function matchesCommand(command: string, prefix: string): boolean {
  const p = prefix.trim()
  return command === p || command.startsWith(`${p} `) || command.startsWith(`${p}\t`)
}

type PathView = { abs: string; rel: string }

function lexicalView(abs: string, cwd: string): PathView {
  return { abs: abs.split(sep).join('/'), rel: relative(cwd, abs).split(sep).join('/') }
}

function globForms(glob: string): string[] {
  if (!isAbsolute(glob)) return [glob]
  const real = realpathOfNearestExisting(glob)
  return real === glob ? [glob] : [glob, real]
}

function viewMatches(glob: string, view: PathView): boolean {
  const re = globToRegExp(glob.replace(/^\.\//, ''))
  return (view.abs !== '' && re.test(view.abs)) || (view.rel !== '' && re.test(view.rel))
}

function matchesPath(
  glob: string,
  views: { lexical: PathView; real: PathView },
  action: 'allow' | 'deny',
): boolean {
  const inReal = globForms(glob).some((g) => viewMatches(g, views.real))
  if (action === 'deny') return inReal || viewMatches(glob, views.lexical)
  return inReal && viewMatches(glob, views.lexical)
}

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
  if (
    hasCommand &&
    rule.action === 'allow' &&
    command !== undefined &&
    /[;&|`<>\n]|\$\(/.test(command)
  ) {
    return false
  }
  if (hasCommand && rule.action === 'allow' && hasEnvOverride(input)) return false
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

export function matchPermissionRules(
  rawRules: unknown,
  toolName: string,
  input: unknown,
  cwd: string,
): RuleDecision {
  const rules = normalizePermissionRules(rawRules)
  if (rules.length === 0) return null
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

export function describePermissionRule(rule: PermissionRule): string {
  const parts: string[] = []
  if (rule.commandPrefix?.length) parts.push(`命令前缀 ${rule.commandPrefix.join(' | ')}`)
  if (rule.pathGlob?.length) parts.push(`路径 ${rule.pathGlob.join(' | ')}`)
  return `${rule.tool}${parts.length > 0 ? `（${parts.join('，')}）` : ''}`
}

export type { RuleDecision }
