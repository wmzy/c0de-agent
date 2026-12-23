import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  AgentsConfig,
  CompactionConfig,
  Config,
  MCPServerConfig,
  MemoryConfig,
  PermissionConfig,
  SecurityConfig,
  ToolMetricsConfig,
  UpdateConfig,
  WebSearchConfig,
} from '../shared/types/config.js'
import { OPTIONAL_TOP_LEVEL_KEYS } from '../shared/types/config.js'
import { readJsonFileSafe } from '../shared/utils/json-file.js'
import { coerce, isPrototypeKey, setPathPatch } from './config-path.js'
import { encryptSecret, isEncryptedSecret } from './secret.js'

const GLOBAL_CONFIG_DIR = '.c0de'
const CONFIG_FILENAME = 'config.json'
const ENV_REF_RE = /^\$([A-Z_][A-Z0-9_]*)$/

function isEnvRef(value: unknown): value is string {
  return typeof value === 'string' && ENV_REF_RE.test(value)
}

function envRefName(value: string): string {
  return value.slice(1)
}

function resolveGlobalConfigDir(): string {
  const envDir = process.env.C0DE_CONFIG_DIR?.trim()
  if (envDir) return isAbsolute(envDir) ? envDir : resolve(envDir)
  return join(homedir(), GLOBAL_CONFIG_DIR)
}

const DEFAULT_CONFIG: Config = {
  providers: [],
  defaultProvider: 'openai',
  defaultModel: 'gpt-4o',
  roleRouting: {},
  fallback: { enabled: false, maxRetries: 3, retryDelay: 2000, chains: {} },
  compaction: {
    enabled: true,
    threshold: 0.8,
    reserveTokens: 8000,
    keepRecentTokens: 20000,
    midTurnEnabled: true,
  },
  tools: { enabled: ['*'], disabled: [] },
  plugins: { enabled: [] },
  mcpServers: [],
  slashCommands: {
    enabled: ['/compact', '/model', '/clear', '/help', '/fork', '/config', '/workflow', '/review'],
  },
  contextFiles: { enabled: true, extra: [] },
  magicKeywords: {
    enabled: true,
    ultrathink: true,
    orchestrate: true,
    workflow: true,
    chillax: true,
  },
  debug: { enabled: false },
  lsp: { servers: {} },
  memory: {
    backend: 'off',
    sharpshooter: {
      intervalMinutes: 5,
      minPromptLength: 16,
      injectionTokenLimit: 15000,
      maxFileLines: 120,
    },
  },
  advisor: { enabled: false, maxNotesPerUpdate: 4, immuneTurns: 3, continueSeverity: 'blocker' },
  assist: { predictionEnabled: false, recapEnabled: false, recapIdleSeconds: 240 },
  toolMetrics: { enabled: true, threshold: 0.8, minSamples: 5 },
  security: { authEnabled: true, allowedOrigins: [] },
  websearch: { provider: 'auto' },
  agents: { subagentConcurrency: 3 },
  permission: { defaultMode: 'default', timeoutAction: 'pause', rules: [] },
  usage: {
    monthlyBudgetUsd: 0,
    globalMonthlyBudgetUsd: 0,
    monthlyTokenBudget: 0,
    globalMonthlyTokenBudget: 0,
    budgetAction: 'warn',
  },
  update: { enabled: true, intervalMs: 60 * 60 * 1000, initialDelayMs: 10_000 },
  theme: 'system',
}

function mergeDefined(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const key of Object.keys(patch)) {
    if (isPrototypeKey(key)) continue
    const val = patch[key]
    if (val === null || val === undefined) continue
    const current = target[key]
    if (typeof val === 'object' && !Array.isArray(val) && isPlainObjectValue(current)) {
      const next = { ...(current as Record<string, unknown>) }
      mergeDefined(next, val as Record<string, unknown>)
      target[key] = next
    } else {
      target[key] = val
    }
  }
}

function isPlainObjectValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mergeConfig(...configs: (Partial<Config> | undefined)[]): Config {
  const result = structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>
  for (const cfg of configs) {
    if (!cfg) continue
    mergeDefined(result, cfg as Record<string, unknown>)
  }
  return result as unknown as Config
}

function readJsonIfExists(path: string): Partial<Config> | undefined {
  return readJsonFileSafe<Partial<Config>>(path) ?? undefined
}

const GLOBAL_ONLY_USAGE_KEYS = ['globalMonthlyBudgetUsd', 'globalMonthlyTokenBudget'] as const

const PROJECT_SERVER_ONLY_KEYS = ['security'] as const

function stripProjectServerKeys(project: Partial<Config> | undefined): Partial<Config> | undefined {
  if (!project) return project
  let stripped = false
  const next: Record<string, unknown> = { ...(project as Record<string, unknown>) }

  for (const k of PROJECT_SERVER_ONLY_KEYS) {
    if (k in next) {
      delete next[k]
      stripped = true
    }
  }

  const usage = project.usage
  if (typeof usage === 'object' && usage !== null && !Array.isArray(usage)) {
    const u = { ...(usage as Record<string, unknown>) }
    for (const k of GLOBAL_ONLY_USAGE_KEYS) {
      if (k in u) {
        delete u[k]
        stripped = true
      }
    }
    next.usage = u
  }

  if (!stripped) return project
  return next as Partial<Config>
}

function projectGlobalOnlyUsageKeys(projectDir?: string): string[] {
  const raw = readJsonIfExists(join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME))
  const usage = raw?.usage
  if (typeof usage !== 'object' || usage === null || Array.isArray(usage)) return []
  return GLOBAL_ONLY_USAGE_KEYS.filter((k) => k in (usage as Record<string, unknown>))
}

function projectSecurityKeys(projectDir?: string): string[] {
  const raw = readJsonIfExists(join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME))
  const sec = raw?.security
  if (typeof sec !== 'object' || sec === null || Array.isArray(sec)) return []
  return Object.keys(sec as Record<string, unknown>)
}

function loadProjectRawScope(projectDir?: string): Partial<Config> | undefined {
  return readJsonIfExists(join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME))
}

function loadConfigScopes(projectDir?: string): {
  global: Partial<Config> | undefined
  project: Partial<Config> | undefined
} {
  const globalPath = join(resolveGlobalConfigDir(), CONFIG_FILENAME)
  const projectPath = join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME)
  return {
    global: readJsonIfExists(globalPath),
    project: stripProjectServerKeys(readJsonIfExists(projectPath)),
  }
}

function assertFiniteNumbers(value: unknown, path: string): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`${path} 含非有限数值 ${value}（JSON 无法表示，拒绝写入）`)
    }
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertFiniteNumbers(value[i], `${path}[${i}]`)
    }
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertFiniteNumbers(v, `${path}.${k}`)
    }
  }
}

function assertValidCompat(value: unknown, path: string): void {
  if (value === undefined) return
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} 必须是对象（收到 ${JSON.stringify(value)}）`)
  }
  const c = value as Record<string, unknown>
  if (
    c.maxTokensField !== undefined &&
    c.maxTokensField !== 'max_tokens' &&
    c.maxTokensField !== 'max_completion_tokens'
  ) {
    throw new Error(
      `${path}.maxTokensField 必须是 max_tokens | max_completion_tokens（收到 ${JSON.stringify(c.maxTokensField)}）`,
    )
  }
  if (
    c.reasoningParam !== undefined &&
    c.reasoningParam !== 'reasoning_effort' &&
    c.reasoningParam !== 'enable_thinking' &&
    c.reasoningParam !== 'none'
  ) {
    throw new Error(
      `${path}.reasoningParam 必须是 reasoning_effort | enable_thinking | none（收到 ${JSON.stringify(c.reasoningParam)}）`,
    )
  }
  if (c.supportsDeveloperRole !== undefined && typeof c.supportsDeveloperRole !== 'boolean') {
    throw new Error(
      `${path}.supportsDeveloperRole 必须是布尔值（收到 ${JSON.stringify(c.supportsDeveloperRole)}）`,
    )
  }
  if (
    c.extraBody !== undefined &&
    (c.extraBody === null || typeof c.extraBody !== 'object' || Array.isArray(c.extraBody))
  ) {
    throw new Error(`${path}.extraBody 必须是对象（收到 ${JSON.stringify(c.extraBody)}）`)
  }
}

function assertValidProviderList(value: unknown, path: string): void {
  if (!Array.isArray(value)) {
    throw new Error(`${path} 必须是 provider 对象数组（${JSON.stringify(value)}）`)
  }
  for (let i = 0; i < value.length; i++) {
    const p = value[i]
    if (p === null || typeof p !== 'object' || Array.isArray(p)) {
      throw new Error(`${path}[${i}] 必须是 provider 对象（收到 ${JSON.stringify(p)}）`)
    }
    const e = p as Record<string, unknown>
    const name = typeof e.name === 'string' && e.name.length > 0 ? e.name : undefined
    const tag = typeof e._tag === 'string' && e._tag.length > 0 ? e._tag : undefined
    if (name === undefined && tag === undefined) {
      throw new Error(`${path}[${i}] 缺少非空字符串 name（收到 ${JSON.stringify(p)}）`)
    }
    if (e.baseURL !== undefined && typeof e.baseURL !== 'string') {
      throw new Error(`${path}[${i}].baseURL 必须是字符串（收到 ${JSON.stringify(e.baseURL)}）`)
    }
    if (e.apiKey !== undefined && typeof e.apiKey !== 'string') {
      throw new Error(`${path}[${i}].apiKey 必须是字符串（收到 ${JSON.stringify(e.apiKey)}）`)
    }
    if (e.promptCacheKey !== undefined && typeof e.promptCacheKey !== 'boolean') {
      throw new Error(
        `${path}[${i}].promptCacheKey 必须是布尔值（收到 ${JSON.stringify(e.promptCacheKey)}）`,
      )
    }
    if (
      e.reasoningParam !== undefined &&
      e.reasoningParam !== 'reasoning_effort' &&
      e.reasoningParam !== 'enable_thinking' &&
      e.reasoningParam !== 'none'
    ) {
      throw new Error(
        `${path}[${i}].reasoningParam 必须是 reasoning_effort | enable_thinking | none（收到 ${JSON.stringify(e.reasoningParam)}）`,
      )
    }
    if (
      e.maxConcurrent !== undefined &&
      (typeof e.maxConcurrent !== 'number' ||
        !Number.isInteger(e.maxConcurrent) ||
        e.maxConcurrent < 1)
    ) {
      throw new Error(
        `${path}[${i}].maxConcurrent 必须是正整数（收到 ${JSON.stringify(e.maxConcurrent)}）`,
      )
    }
    assertValidCompat(e.compat, `${path}[${i}].compat`)
    if (e.models !== undefined && e.models !== null && typeof e.models === 'object') {
      const models = e.models as Record<string, unknown>
      for (const [modelName, override] of Object.entries(models)) {
        if (override !== null && typeof override === 'object' && !Array.isArray(override)) {
          assertValidCompat(
            (override as Record<string, unknown>).compat,
            `${path}[${i}].models[${JSON.stringify(modelName)}].compat`,
          )
        }
      }
    }
  }
}

function applyScopedPatch(
  base: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  assertFiniteNumbers(patch, 'config')
  const result: Record<string, unknown> = { ...(base ?? {}) }
  for (const [key, val] of Object.entries(patch)) {
    if (isPrototypeKey(key)) continue
    if (val === undefined) continue
    if (val === null) {
      delete result[key]
      continue
    }
    if (key === 'providers') {
      assertValidProviderList(val, 'config.providers')
    }
    const current = result[key]
    if (
      typeof val === 'object' &&
      !Array.isArray(val) &&
      current !== null &&
      typeof current === 'object' &&
      !Array.isArray(current)
    ) {
      result[key] = applyScopedPatch(
        current as Record<string, unknown>,
        val as Record<string, unknown>,
      )
    } else {
      result[key] = val
    }
  }
  return result
}

function mergeRaw(...cfgs: (Record<string, unknown> | undefined)[]): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const cfg of cfgs) {
    if (!cfg) continue
    for (const [key, val] of Object.entries(cfg)) {
      if (isPrototypeKey(key)) continue
      if (val === undefined) continue
      const current = result[key]
      if (
        val !== null &&
        typeof val === 'object' &&
        !Array.isArray(val) &&
        current !== null &&
        typeof current === 'object' &&
        !Array.isArray(current)
      ) {
        result[key] = mergeRaw(current as Record<string, unknown>, val as Record<string, unknown>)
      } else {
        result[key] = val
      }
    }
  }
  return result
}

async function saveConfigScoped(
  scope: 'global' | 'project',
  projectDir: string | undefined,
  data: Record<string, unknown>,
): Promise<void> {
  const dir =
    scope === 'global' ? resolveGlobalConfigDir() : join(projectDir ?? process.cwd(), '.c0de')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const path = join(dir, CONFIG_FILENAME)
  const hardened = redactSensitiveOnSave(data)
  writeFileSync(path, JSON.stringify(hardened, null, 2), 'utf-8')
  try {
    chmodSync(path, 0o600)
  } catch {}
}

function redactSensitiveOnSave(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(data)) {
    if (isPrototypeKey(key)) continue
    if (key === 'providers' && Array.isArray(val)) {
      out[key] = (val as unknown[]).map((p) => {
        if (p === null || typeof p !== 'object') return p
        const apiKey = (p as Record<string, unknown>).apiKey
        if (
          typeof apiKey === 'string' &&
          apiKey.length > 0 &&
          !isEncryptedSecret(apiKey) &&
          !isEnvRef(apiKey)
        ) {
          return { ...(p as Record<string, unknown>), apiKey: encryptSecret(apiKey) }
        }
        return p
      })
      continue
    }
    if (key === 'websearch' && val !== null && typeof val === 'object') {
      const ws = { ...(val as Record<string, unknown>) }
      for (const k of ['tavilyApiKey', 'braveApiKey'] as const) {
        const v = ws[k]
        if (typeof v === 'string' && v.length > 0 && !isEncryptedSecret(v)) {
          ws[k] = encryptSecret(v)
        }
      }
      out[key] = ws
      continue
    }
    out[key] = val
  }
  return out
}

async function loadConfig(projectDir?: string): Promise<Config> {
  const globalPath = join(resolveGlobalConfigDir(), CONFIG_FILENAME)
  const projectPath = join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME)
  const global = readJsonIfExists(globalPath)
  const projectRaw = readJsonIfExists(projectPath)
  const project = stripProjectServerKeys(projectRaw)
  const rawSecurity = projectRaw?.security
  if (typeof rawSecurity === 'object' && rawSecurity !== null && !Array.isArray(rawSecurity)) {
    const keys = Object.keys(rawSecurity as Record<string, unknown>)
    if (keys.length > 0) {
      console.warn(
        `[config] 项目配置含 security 键（${keys.join('、')}，服务端全局参数），已忽略——` +
          `请在全局配置（${join(resolveGlobalConfigDir(), CONFIG_FILENAME)}）或 c0de config set --global 设置。`,
      )
    }
  }
  const rawUsageKeys = projectGlobalOnlyUsageKeys(projectDir)
  if (rawUsageKeys.length > 0) {
    console.warn(
      `[config] 项目配置含全局口径预算键（${rawUsageKeys.join('、')}，服务端全局参数），已忽略——` +
        `请在全局配置（${join(resolveGlobalConfigDir(), CONFIG_FILENAME)}）或 c0de config set --global 设置。`,
    )
  }
  warnUnknownConfigKeys('global', global)
  warnUnknownConfigKeys('project', project)
  for (const [scope, data] of [
    ['global', global],
    ['project', project],
  ] as const) {
    for (const w of collectConfigMigrationWarnings(scope, data)) console.warn(`[config] ${w}`)
  }
  return mergeConfig(global, project)
}

export function collectConfigMigrationWarnings(
  scope: 'global' | 'project',
  data: Record<string, unknown> | undefined,
): string[] {
  if (!data) return []
  const scopeLabel = scope === 'global' ? '全局' : '项目'
  const out: string[] = []
  const tools = data.tools
  if (typeof tools === 'object' && tools !== null && !Array.isArray(tools)) {
    const enabled = (tools as Record<string, unknown>).enabled
    if (Array.isArray(enabled) && enabled.length === 0) {
      out.push(
        `${scopeLabel}配置的 tools.enabled 为空数组：旧版含义「启用全部」已改为「禁用全部」——` +
          `如需启用全部，请改为 ["*"]，或删除该键恢复默认值。`,
      )
    }
  }
  const slash = data.slashCommands
  if (typeof slash === 'object' && slash !== null && !Array.isArray(slash)) {
    const enabled = (slash as Record<string, unknown>).enabled
    if (Array.isArray(enabled) && enabled.length === 0) {
      out.push(
        `${scopeLabel}配置的 slashCommands.enabled 为空数组：旧版含义「全部启用」已改为「禁用全部」` +
          `（与 tools.enabled 语义统一）——如需启用全部，请改为 ["*"]，或删除该键恢复默认值。`,
      )
    }
  }
  return out
}

const KNOWN_CONFIG_KEYS = new Set<string>([
  ...Object.keys(DEFAULT_CONFIG),
  ...OPTIONAL_TOP_LEVEL_KEYS,
])

function collectUnknownConfigKeys(data: Record<string, unknown> | undefined): string[] {
  if (!data) return []
  return Object.keys(data).filter((k) => !KNOWN_CONFIG_KEYS.has(k))
}

function warnUnknownConfigKeys(
  scope: 'global' | 'project',
  data: Record<string, unknown> | undefined,
): void {
  const unknown = collectUnknownConfigKeys(data)
  if (unknown.length === 0) return
  console.warn(
    `[config] ${scope} 配置包含未知键：${unknown.join(', ')}。` +
      `这些键不会生效——请检查拼写，或移除过时配置。有效顶层键：${[...KNOWN_CONFIG_KEYS].join(', ')}`,
  )
}

type ConfigSetFailureCode = 'UNKNOWN_TOP_KEY' | 'SECURITY_PROJECT_SCOPE'

type ConfigSetFailure = Error & { code: ConfigSetFailureCode; topKey: string }

function configSetFailure(code: ConfigSetFailureCode, topKey: string): ConfigSetFailure {
  const error = new Error(`config set rejected: ${code} (${topKey})`) as ConfigSetFailure
  error.code = code
  error.topKey = topKey
  return error
}

function isConfigSetFailure(error: unknown): error is ConfigSetFailure {
  if (!(error instanceof Error)) return false
  const code = (error as Partial<ConfigSetFailure>).code
  return code === 'UNKNOWN_TOP_KEY' || code === 'SECURITY_PROJECT_SCOPE'
}

async function setConfigKey(
  scope: 'global' | 'project',
  projectDir: string | undefined,
  key: string,
  rawValue: string,
): Promise<unknown> {
  const topKey = key.split('.')[0] ?? ''
  if (!KNOWN_CONFIG_KEYS.has(topKey)) throw configSetFailure('UNKNOWN_TOP_KEY', topKey)
  if (scope === 'project' && topKey === 'security') {
    throw configSetFailure('SECURITY_PROJECT_SCOPE', topKey)
  }
  const scopes = loadConfigScopes(projectDir)
  const scopeCfg = scope === 'global' ? scopes.global : scopes.project
  const value = coerce(rawValue)
  const next = applyScopedPatch(scopeCfg ?? {}, setPathPatch(key, value))
  await saveConfigScoped(scope, projectDir, next)
  return value
}

export type {
  AgentsConfig,
  CompactionConfig,
  Config,
  ConfigSetFailure,
  ConfigSetFailureCode,
  MCPServerConfig,
  MemoryConfig,
  PermissionConfig,
  SecurityConfig,
  ToolMetricsConfig,
  UpdateConfig,
  WebSearchConfig,
}
export {
  applyScopedPatch,
  collectUnknownConfigKeys,
  DEFAULT_CONFIG,
  envRefName,
  GLOBAL_ONLY_USAGE_KEYS,
  isConfigSetFailure,
  isEnvRef,
  KNOWN_CONFIG_KEYS,
  loadConfig,
  loadConfigScopes,
  loadProjectRawScope,
  mergeConfig,
  mergeRaw,
  projectGlobalOnlyUsageKeys,
  projectSecurityKeys,
  resolveGlobalConfigDir,
  saveConfigScoped,
  setConfigKey,
  stripProjectServerKeys,
  warnUnknownConfigKeys,
}
