import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export type LoadedContextFile = {
  path: string
  content: string
  forSubagents: boolean
}

export type DomainRuleHint = { name: string; globs: string; description: string }

export type DeepAgentsMd = { path: string; dir: string }

export type ContextFileBundle = {
  files: LoadedContextFile[]
  domainRules: DomainRuleHint[]
  deepAgentsMd: DeepAgentsMd[]
}

export const EMPTY_CONTEXT_FILES: ContextFileBundle = {
  files: [],
  domainRules: [],
  deepAgentsMd: [],
}

const CACHE_TTL_MS = 5_000
const discoveryCache = new Map<string, { expiresAt: number; bundle: ContextFileBundle }>()

export function clearContextFilesCache(): void {
  discoveryCache.clear()
}

function findRepoRoot(from: string): string | null {
  let cur = resolve(from)
  for (;;) {
    if (existsSync(join(cur, '.git'))) return cur
    const parent = dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
}

function readTextFile(path: string): string | null {
  try {
    if (!statSync(path).isFile()) return null
    const text = readFileSync(path, 'utf8')
    return text.length > 0 ? text : null
  } catch {
    return null
  }
}

function walkUp(start: string, boundary: string): string[] {
  const dirs: string[] = []
  let cur = resolve(start)
  const stop = resolve(boundary)
  for (;;) {
    dirs.push(cur)
    if (cur === stop) break
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return dirs
}

function splitFrontmatter(md: string): { body: string; fm: Record<string, string> } {
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n?/.exec(md)
  if (!m) return { body: md, fm: {} }
  const fm: Record<string, string> = {}
  for (const line of (m[1] ?? '').split('\n')) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim())
    if (kv) fm[kv[1] ?? ''] = (kv[2] ?? '').trim()
  }
  return { body: md.slice(m[0].length), fm }
}

function fmAlways(fm: Record<string, string>): boolean {
  const v = fm.alwaysApply ?? fm.always ?? fm.trigger_always
  return v === 'true' || v === 'True'
}

function fmGlobs(fm: Record<string, string>): string | undefined {
  const v = fm.globs ?? fm.trigger_glob
  if (!v) return undefined
  const inner = /^\[.*\]$/.test(v) ? v.slice(1, -1) : v
  return inner
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
    .join(', ')
}

const AT_IMPORT_RE = /(^|[ \t])@([./~A-Za-z0-9_-](?:\\ |[^\s])*)/g
const MAX_AT_IMPORT_EXPANSIONS = 256

function isFenceLine(line: string): boolean {
  return /^( {0,3})(`{3,}|~{3,})/.test(line)
}

export function expandAtImports(text: string, fromFile: string): string {
  let budget = MAX_AT_IMPORT_EXPANSIONS
  const expand = (content: string, file: string, chain: string[]): string => {
    if (budget <= 0) return content
    const lines = content.split('\n')
    let inFence = false
    const out: string[] = []
    for (const line of lines) {
      if (isFenceLine(line)) {
        inFence = !inFence
        out.push(line)
        continue
      }
      if (inFence) {
        out.push(line)
        continue
      }
      let result = ''
      let rest = line
      for (;;) {
        const tick = rest.indexOf('`')
        if (tick === -1) {
          result += expandSegment(rest, file, chain)
          break
        }
        result += expandSegment(rest.slice(0, tick), file, chain)
        const close = rest.indexOf('`', tick + 1)
        if (close === -1) {
          result += rest.slice(tick)
          break
        }
        result += rest.slice(tick, close + 1)
        rest = rest.slice(close + 1)
      }
      out.push(result)
    }
    return out.join('\n')
  }

  const expandSegment = (segment: string, file: string, chain: string[]): string => {
    if (!segment.includes('@')) return segment
    AT_IMPORT_RE.lastIndex = 0
    return segment.replace(AT_IMPORT_RE, (whole, lead: string, ref: string) => {
      if (budget <= 0) return whole
      const target = ref.replace(/[.,;:!?)\]}"']+$/, '')
      if (!target || !/[./~]/.test(target)) return whole
      let abs: string
      if (target.startsWith('~/')) abs = join(homedir(), target.slice(2))
      else if (target.startsWith('/')) abs = target
      else abs = resolve(dirname(file), target.replace(/\\ /g, ' '))
      if (chain.includes(abs)) return whole
      const imported = readTextFile(abs)
      if (imported === null) return whole
      budget -= 1
      return lead + expand(imported, abs, [...chain, abs])
    })
  }

  return expand(text, resolve(fromFile), [resolve(fromFile)])
}

export function closeOpenFence(content: string): string {
  let fences = 0
  for (const line of content.split('\n')) {
    if (isFenceLine(line)) fences += 1
  }
  return fences % 2 === 1 ? `${content}\n\`\`\`` : content
}

const HIDDEN_SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  'target',
])
const DEEP_AGENTS_MD_LIMIT = 200

function validateExtraName(name: string): boolean {
  if (!name || name.includes('/') || name.includes('\\')) return false
  return !['agents.md', 'claude.md'].includes(name.toLowerCase())
}

function scanDeepAgentsMd(cwd: string, loaded: Set<string>): DeepAgentsMd[] {
  const out: DeepAgentsMd[] = []
  const walk = (dir: string, depth: number): void => {
    if (out.length >= DEEP_AGENTS_MD_LIMIT || depth > 3) return
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.startsWith('.') || HIDDEN_SKIP.has(entry)) continue
      const path = join(dir, entry)
      let isDir: boolean
      try {
        isDir = statSync(path).isDirectory()
      } catch {
        continue
      }
      if (isDir) {
        walk(path, depth + 1)
      } else if (entry === 'AGENTS.md' && !loaded.has(path)) {
        out.push({ path, dir })
        loaded.add(path)
        if (out.length >= DEEP_AGENTS_MD_LIMIT) return
      }
    }
  }
  walk(cwd, 0)
  return out
}

export function discoverContextFiles(
  cwd: string,
  opts: { enabled?: boolean; extra?: string[] } = {},
): ContextFileBundle {
  if (opts.enabled === false) return EMPTY_CONTEXT_FILES
  const key = `${resolve(cwd)}|${JSON.stringify(opts)}`
  const cached = discoveryCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.bundle
  const bundle = discoverContextFilesUncached(cwd, opts)
  discoveryCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, bundle })
  return bundle
}

function discoverContextFilesUncached(
  cwd: string,
  opts: { enabled?: boolean; extra?: string[] } = {},
): ContextFileBundle {
  const root = resolve(cwd)
  const repoRoot = findRepoRoot(root)
  const boundary = repoRoot ?? root
  const dirs = walkUp(root, boundary)

  const files: LoadedContextFile[] = []
  const domainRules: DomainRuleHint[] = []
  const loadedPaths = new Set<string>()

  const push = (path: string, content: string, forSubagents: boolean): void => {
    const abs = resolve(path)
    if (loadedPaths.has(abs)) return
    loadedPaths.add(abs)
    files.push({
      path: abs,
      content: closeOpenFence(expandAtImports(content, abs)),
      forSubagents,
    })
  }

  for (const dir of dirs) {
    const agents = readTextFile(join(dir, 'AGENTS.md'))
    const picked = agents ?? readTextFile(join(dir, 'CLAUDE.md'))
    if (picked !== null) push(join(dir, agents !== null ? 'AGENTS.md' : 'CLAUDE.md'), picked, false)
  }

  for (const name of (opts.extra ?? []).filter(validateExtraName)) {
    for (const dir of dirs) {
      const text = readTextFile(join(dir, name))
      if (text !== null) push(join(dir, name), text, true)
    }
  }

  const copilot = readTextFile(join(root, '.github', 'copilot-instructions.md'))
  if (copilot !== null) push(join(root, '.github', 'copilot-instructions.md'), copilot, true)

  const cursorLegacy = readTextFile(join(root, '.cursorrules'))
  if (cursorLegacy !== null) push(join(root, '.cursorrules'), cursorLegacy, true)

  for (const rulesDir of [join(root, '.cursor', 'rules'), join(root, '.windsurf', 'rules')]) {
    let entries: string[]
    try {
      entries = readdirSync(rulesDir)
    } catch {
      continue
    }
    for (const entry of entries.sort()) {
      if (!/\.(md|mdc)$/.test(entry)) continue
      const path = join(rulesDir, entry)
      const text = readTextFile(path)
      if (text === null) continue
      const { body, fm } = splitFrontmatter(text)
      const name = entry.replace(/\.(md|mdc)$/, '')
      const globs = fmGlobs(fm)
      if (fmAlways(fm)) {
        push(path, body, true)
      } else if (globs) {
        domainRules.push({ name, globs, description: fm.description ?? '' })
      }
    }
  }

  for (const dir of dirs) {
    const p = join(dir, '.clinerules')
    if (!existsSync(p)) continue
    try {
      if (statSync(p).isDirectory()) {
        for (const entry of readdirSync(p).sort()) {
          if (!/\.md$/.test(entry)) continue
          const text = readTextFile(join(p, entry))
          if (text !== null) push(join(p, entry), text, true)
        }
      } else {
        const text = readTextFile(p)
        if (text !== null) push(p, text, true)
      }
    } catch {}
    break
  }

  const deepAgentsMd = scanDeepAgentsMd(root, loadedPaths)

  return { files, domainRules, deepAgentsMd }
}

export function renderContextFilesSection(bundle: ContextFileBundle): string {
  const { files, domainRules, deepAgentsMd } = bundle
  if (files.length === 0 && domainRules.length === 0 && deepAgentsMd.length === 0) return ''
  const lines: string[] = ['<repo-rules>']
  if (files.length > 0) {
    lines.push(
      "The user's repository ships these context files. You MUST follow them for all tasks in this repo:",
    )
    for (const f of files) {
      lines.push(`<file path="${f.path}">`)
      lines.push(f.content.trim())
      lines.push('</file>')
    }
  }
  if (domainRules.length > 0) {
    lines.push(
      'Glob-scoped rule files exist (read them with the read tool before editing files they match):',
    )
    for (const r of domainRules) {
      lines.push(`- ${r.name} (${r.globs})${r.description ? `: ${r.description}` : ''}`)
    }
  }
  if (deepAgentsMd.length > 0) {
    lines.push(
      'Deeper AGENTS.md files exist (deeper rules override higher ones — read them before changing files under their directories):',
    )
    for (const d of deepAgentsMd) lines.push(`- ${d.path}`)
  }
  lines.push('</repo-rules>')
  return lines.join('\n')
}
