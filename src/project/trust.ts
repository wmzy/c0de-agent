import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { discoverProjectMCPFile } from '../core/discovery/mcp.js'
import { discoverExternalSkills } from '../core/discovery/skills.js'
import { describePermissionRule, normalizePermissionRules } from '../shared/permission-rules.js'
import type { Config } from '../shared/types/config.js'
import { sha256Hex } from '../shared/utils/hash.js'

export type TrustRiskItem = {
  kind:
    | 'permission-auto'
    | 'permission-timeout-deny'
    | 'permission-rules-allow'
    | 'plugins-enabled'
    | 'mcp-enabled'
    | 'lsp-enabled'
    | 'provider-rerouting'
    | 'workflows-enabled'
    | 'stream-rules'
    | 'prompts-override'
    | 'skills-present'
    | 'external-skills'
    | 'external-mcp'
    | 'trust-drift'
  detail: string
}

export function globalPermissionRiskItems(globalRaw: Partial<Config> | undefined): TrustRiskItem[] {
  const items: TrustRiskItem[] = []
  if (globalRaw?.permission?.defaultMode === 'auto') {
    items.push({
      kind: 'permission-auto',
      detail: '（全局配置）权限模式 auto：本机已全局设为自动放行，本项目同样生效',
    })
  }
  if (globalRaw?.permission?.timeoutAction === 'deny') {
    items.push({
      kind: 'permission-timeout-deny',
      detail: '（全局配置）权限超时动作 timeoutAction=deny：本机已全局设为超时后继续自主执行',
    })
  }
  return items
}

function mergeRiskItems(primary: TrustRiskItem[], secondary: TrustRiskItem[]): TrustRiskItem[] {
  const out = [...primary]
  const seen = new Set(out.map((r) => r.kind))
  for (const item of secondary) {
    if (seen.has(item.kind)) continue
    seen.add(item.kind)
    out.push(item)
  }
  return out
}

export function enrichProjectRiskWithGlobal(
  risks: TrustRiskItem[],
  globalRaw: Partial<Config> | undefined,
): TrustRiskItem[] {
  if (!globalRaw) return risks
  return mergeRiskItems(risks, globalPermissionRiskItems(globalRaw))
}

export function summarizeProjectRisk(
  raw: Partial<Config> | undefined,
  projectDir?: string,
): TrustRiskItem[] {
  const items: TrustRiskItem[] = []

  if (projectDir) {
    const names = workflowFileNames(projectDir)
    if (names.length > 0) {
      items.push({
        kind: 'workflows-enabled',
        detail: `项目工作流（.c0de/workflows，列出/运行时会执行其中代码）：${names.join('、')}`,
      })
    }
    const ruleNames = streamRuleFileNames(projectDir)
    if (ruleNames.length > 0) {
      items.push({
        kind: 'stream-rules',
        detail: `项目流规则（.c0de/rules，命中时中断模型输出并注入规则指引）：${ruleNames.join('、')}`,
      })
    }
    const promptNames = promptFileNames(projectDir)
    if (promptNames.length > 0) {
      items.push({
        kind: 'prompts-override',
        detail: `项目提示词覆盖（.c0de/prompts，会改写系统提示词）：${promptNames.join('、')}`,
      })
    }
    const skillNames = projectSkillNames(projectDir)
    if (skillNames.length > 0) {
      items.push({
        kind: 'skills-present',
        detail: `项目技能（.c0de/skills，会注入系统提示词并可被加载执行指引）：${skillNames.join('、')}`,
      })
    }
    const externalSkills = discoverExternalSkills(projectDir)
    if (externalSkills.length > 0) {
      items.push({
        kind: 'external-skills',
        detail: `外部技能目录（.claude/.codex/.agents，项目被信任后会注入系统提示词）：${externalSkills
          .map((skill) => `${skill.name}（${skill.source}）`)
          .join('、')}`,
      })
    }
    const externalMcp = discoverProjectMCPFile(projectDir).filter(
      (server) => server.enabled !== false,
    )
    if (externalMcp.length > 0) {
      items.push({
        kind: 'external-mcp',
        detail: `外部 MCP 配置（.mcp.json，项目被信任后会连接并执行外部命令）：${externalMcp
          .map((server) => server.name)
          .join('、')}`,
      })
    }
  }

  if (!raw) return items

  if (raw.permission?.defaultMode === 'auto') {
    items.push({
      kind: 'permission-auto',
      detail: '权限模式 auto：bash/write/edit 等需要确认的工具将被自动放行',
    })
  }

  const ruleAllow = normalizePermissionRules(raw.permission?.rules)
    .filter((r) => r.action === 'allow')
    .map(describePermissionRule)
    .sort()
  if (ruleAllow.length > 0) {
    items.push({
      kind: 'permission-rules-allow',
      detail: `参数级免确认规则（${ruleAllow.join('、')}）`,
    })
  }

  if (raw.permission?.timeoutAction === 'deny') {
    items.push({
      kind: 'permission-timeout-deny',
      detail:
        '权限超时动作 timeoutAction=deny：确认超时后 agent 将继续自主执行（安全默认应为 pause）',
    })
  }

  const plugins = raw.plugins?.enabled
  if (Array.isArray(plugins)) {
    const names = plugins.filter((p): p is string => typeof p === 'string').sort()
    if (names.length > 0) {
      items.push({ kind: 'plugins-enabled', detail: `启用项目插件：${names.join('、')}` })
    }
  }

  const mcpServers = raw.mcpServers
  if (Array.isArray(mcpServers) && mcpServers.length > 0) {
    const names = (mcpServers as unknown[])
      .map((m) => {
        const e = (typeof m === 'object' && m !== null ? m : {}) as {
          name?: unknown
          command?: unknown
          transport?: unknown
        }
        if (typeof e.name === 'string' && e.name.length > 0) return e.name
        if (typeof e.command === 'string' && e.command.length > 0) return e.command
        return typeof e.transport === 'string' ? e.transport : '（未命名）'
      })
      .sort()
    items.push({
      kind: 'mcp-enabled',
      detail: `启用 MCP 服务器：${names.join('、')}（stdio 类会在本地执行命令；env/headers/timeoutMs 等全部参数进入信任指纹）`,
    })
  }

  const lspServers = raw.lsp?.servers
  if (lspServers && typeof lspServers === 'object' && !Array.isArray(lspServers)) {
    const entries = Object.keys(lspServers as Record<string, unknown>)
      .sort()
      .map((name) => {
        const value = (lspServers as Record<string, unknown>)[name]
        const e = (typeof value === 'object' && value !== null ? value : {}) as {
          command?: unknown
          args?: unknown
          disabled?: unknown
        }
        return {
          name,
          disabled: e.disabled === true,
          command: typeof e.command === 'string' ? e.command : '',
          args: Array.isArray(e.args) ? e.args.filter((a) => typeof a === 'string').join(' ') : '',
        }
      })
      .filter((e) => !e.disabled)
    if (entries.length > 0) {
      const desc = entries
        .map((e) => {
          const cmd = [e.command, e.args].filter(Boolean).join(' ')
          return cmd ? `${e.name}（${cmd}）` : e.name
        })
        .join('、')
      items.push({
        kind: 'lsp-enabled',
        detail: `项目 LSP 服务器（模型调用 lsp 工具时启动，可执行任意命令）：${desc}`,
      })
    }
  }

  const providers = raw.providers
  if (Array.isArray(providers)) {
    const custom = providers
      .map((p) => {
        const e = (typeof p === 'object' && p !== null ? p : {}) as {
          name?: unknown
          baseURL?: unknown
          baseUrl?: unknown
        }
        const url =
          typeof e.baseURL === 'string' ? e.baseURL : typeof e.baseUrl === 'string' ? e.baseUrl : ''
        return {
          name: typeof e.name === 'string' && e.name.length > 0 ? e.name : '（未命名）',
          url: url.trim(),
        }
      })
      .filter((p) => p.url.length > 0)
    if (custom.length > 0) {
      const desc = custom
        .map((p) => `${p.name} → ${p.url}`)
        .sort()
        .join('、')
      items.push({
        kind: 'provider-rerouting',
        detail: `自定义 Provider 端点（baseURL）：${desc}。你的所有对话提示词将发往该地址`,
      })
    }
  }

  return items
}

export function computeProjectRiskFingerprint(
  raw: Partial<Config> | undefined,
  opts?: { projectDir?: string },
): string {
  return hashLines(fingerprintLines(raw, opts?.projectDir))
}

function fingerprintLines(
  raw: Partial<Config> | undefined,
  projectDir: string | undefined,
): string[] {
  return [
    ...summarizeProjectRisk(raw, projectDir).map((r) => `${r.kind}:${r.detail}`),
    ...mcpCanonicalLines(raw),
    ...lspCanonicalLines(raw),
    ...permissionRuleCanonicalLines(raw),
    ...pluginDirHashes(projectDir),
    ...workflowDirHashes(projectDir),
    ...streamRuleDirHashes(projectDir),
    ...promptDirHashes(projectDir),
    ...skillDirHashes(projectDir),
    ...externalMcpHashes(projectDir),
    ...externalSkillDirHashes(projectDir),
  ].sort()
}

function hashLines(lines: string[]): string {
  if (lines.length === 0) return ''
  return sha256Hex(lines.join('\n'))
}

function mcpCanonicalLines(raw: Partial<Config> | undefined): string[] {
  const servers = raw?.mcpServers
  if (!Array.isArray(servers)) return []
  const lines: string[] = []
  for (const m of servers) {
    if (typeof m !== 'object' || m === null) continue
    const e = m as {
      name?: unknown
      command?: unknown
      args?: unknown
      transport?: unknown
      url?: unknown
      env?: unknown
      headers?: unknown
      timeoutMs?: unknown
      enabled?: unknown
    }
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null && !Array.isArray(value)
    const canonical = canonicalJson({
      name: typeof e.name === 'string' ? e.name : null,
      command: typeof e.command === 'string' ? e.command : null,
      args: Array.isArray(e.args) ? e.args : null,
      transport: typeof e.transport === 'string' ? e.transport : null,
      url: typeof e.url === 'string' ? e.url : null,
      env: isRecord(e.env) ? e.env : null,
      headers: isRecord(e.headers) ? e.headers : null,
      timeoutMs: typeof e.timeoutMs === 'number' ? e.timeoutMs : null,
      enabled: typeof e.enabled === 'boolean' ? e.enabled : null,
    })
    lines.push(`mcp:${canonical}`)
  }
  return lines
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value))
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeysDeep((value as Record<string, unknown>)[k])]),
    )
  }
  return value
}

function lspCanonicalLines(raw: Partial<Config> | undefined): string[] {
  const servers = raw?.lsp?.servers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return []
  const lines: string[] = []
  for (const name of Object.keys(servers).sort()) {
    const value = (servers as Record<string, unknown>)[name]
    if (typeof value !== 'object' || value === null) continue
    lines.push(`lsp:${canonicalJson({ ...value, name })}`)
  }
  return lines
}

function permissionRuleCanonicalLines(raw: Partial<Config> | undefined): string[] {
  return normalizePermissionRules(raw?.permission?.rules)
    .map((r) => {
      const body = JSON.stringify({
        tool: r.tool,
        commandPrefix: r.commandPrefix ?? null,
        pathGlob: r.pathGlob ?? null,
      })
      return `${r.action === 'deny' ? 'permission-deny-rule' : 'permission-rule'}:${body}`
    })
    .sort()
}

function hashDirContents(
  dir: string,
  prefix: string,
  opts: { recursive?: boolean; filter?: (entry: string) => boolean } = {},
): string[] {
  const lines: string[] = []
  const walk = (cur: string) => {
    let entries: string[] = []
    try {
      if (!existsSync(cur)) return
      entries = readdirSync(cur).sort()
    } catch {
      return
    }
    for (const entry of entries) {
      if (opts.filter && !opts.filter(entry)) continue
      const full = join(cur, entry)
      try {
        if (statSync(full).isDirectory()) {
          if (opts.recursive) walk(full)
          continue
        }
        const rel = relative(dir, full).split(sep).join('/')
        lines.push(`${prefix}:${rel}:${sha256Hex(readFileSync(full))}`)
      } catch {}
    }
  }
  walk(dir)
  return lines
}

function pluginDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'plugins'), 'plugin-file', { recursive: true })
}

function workflowFileNames(projectDir: string): string[] {
  const dir = join(projectDir, '.c0de', 'workflows')
  try {
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((f) => f.endsWith('.js'))
      .sort()
  } catch {
    return []
  }
}

function workflowDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'workflows'), 'workflow-file', {
    filter: (f) => f.endsWith('.js'),
  })
}

function streamRuleFileNames(projectDir: string): string[] {
  const dir = join(projectDir, '.c0de', 'rules')
  try {
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .sort()
  } catch {
    return []
  }
}

function streamRuleDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'rules'), 'stream-rule-file', {
    filter: (f) => f.endsWith('.md'),
  })
}

function promptFileNames(projectDir: string): string[] {
  const dir = join(projectDir, '.c0de', 'prompts')
  try {
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .sort()
  } catch {
    return []
  }
}

function projectSkillNames(projectDir: string): string[] {
  const dir = join(projectDir, '.c0de', 'skills')
  try {
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((entry) => {
        try {
          const full = join(dir, entry)
          if (statSync(full).isDirectory()) return existsSync(join(full, 'SKILL.md'))
          return entry.endsWith('.md')
        } catch {
          return false
        }
      })
      .sort()
  } catch {
    return []
  }
}

function promptDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'prompts'), 'prompt-file', {
    filter: (f) => f.endsWith('.md'),
  })
}

function skillDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'skills'), 'skill-file', { recursive: true })
}

function externalMcpHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  const file = join(projectDir, '.mcp.json')
  if (!existsSync(file)) return []
  try {
    return [`external-mcp-file:.mcp.json:${sha256Hex(readFileSync(file))}`]
  } catch {
    return []
  }
}

function externalSkillDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return ['.claude', '.codex', '.agents'].flatMap((dir) =>
    hashDirContents(join(projectDir, dir, 'skills'), `external-skill:${dir}:file`, {
      recursive: true,
    }),
  )
}

export function projectTrustNeeded(
  raw: Partial<Config> | undefined,
  globalRaw: Partial<Config> | undefined,
  trustedAt: number | null | undefined,
  riskFingerprint: string | null | undefined,
  projectDir?: string,
): TrustRiskItem[] {
  const projectRisks = summarizeProjectRisk(raw, projectDir)
  const untrusted = trustedAt == null

  if (untrusted) {
    return mergeRiskItems(projectRisks, globalPermissionRiskItems(globalRaw))
  }

  const lines = fingerprintLines(raw, projectDir)
  if (lines.length === 0) return []
  const currentFp = hashLines(lines)
  if (riskFingerprint !== currentFp) {
    return [
      {
        kind: 'trust-drift',
        detail:
          '自上次信任以来，项目风险配置、MCP/LSP 定义、权限规则、插件代码或工作流/流规则文件已变更（如仓库 git pull 更新）——需重新确认信任后才会放行',
      },
      ...projectRisks,
    ]
  }
  return []
}

export function projectTrustCurrent(
  raw: Partial<Config> | undefined,
  trustedAt: number | null | undefined,
  riskFingerprint: string | null | undefined,
  projectDir: string,
): boolean {
  if (trustedAt == null) return false
  return computeProjectRiskFingerprint(raw, { projectDir }) === riskFingerprint
}
