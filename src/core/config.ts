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

/**
 * 全局配置根目录：默认 `~/.c0de`；C0DE_CONFIG_DIR 环境变量可整体重定向
 * （相对路径按进程 cwd 解析），全局工作流/插件同样落于此根下。
 * 与 C0DE_DB_DIR 同口径——开发隔离场景把全局配置从安装版默认位置切到独立目录。
 */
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
  fallback: { enabled: false, maxRetries: 3, retryDelay: 2000 },
  compaction: {
    enabled: true,
    threshold: 0.8,
    reserveTokens: 8000,
    keepRecentTokens: 4000,
    midTurnEnabled: false,
  },
  // enabled 语义（P1-1 修复「空=全部」安全陷阱）：
  //   ['*']（通配）= 启用全部注册工具（默认）；[] = 无工具（fail-closed）；
  //   非空名单 = 默认工具集。CLI print 与 Web chat 统一经 resolveEnabledToolNames 解析。
  tools: { enabled: ['*'], disabled: [] },
  plugins: { enabled: [] },
  mcpServers: [],
  slashCommands: {
    enabled: ['/compact', '/model', '/clear', '/help', '/fork', '/config', '/workflow', '/review'],
  },
  contextFiles: { enabled: true, extra: [] },
  magicKeywords: { enabled: true, ultrathink: true, orchestrate: true, workflow: true },
  debug: { enabled: false },
  lsp: { servers: {} },
  // 跨会话项目决策记忆（sharpshooter）：默认 'off'——用户显式开启才提取/注入，
  // 与权限/预算等主动开关同口径（避免升级后行为静默变化）。
  memory: {
    backend: 'off',
    sharpshooter: {
      intervalMinutes: 5,
      minPromptLength: 16,
      injectionTokenLimit: 15000,
      maxFileLines: 120,
    },
  },
  // Advisor 影子审查：默认关闭——每个 tool round 一次额外 LLM 调用是显式
  // 成本项，用户开启后才注入运行时（与权限/预算等主动开关同口径）。
  advisor: { enabled: false, maxNotesPerUpdate: 4, immuneTurns: 3 },
  // 交互辅助（oh-my-pi 口径迁移）：默认关闭——每次触发都是一次额外计费请求
  //（预测=每轮一次全上下文请求；回顾=空闲一次），用户显式开启。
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

/**
 * 只合并「有值」的键：`null` 与 `undefined` 同义——此作用域没有覆盖该键，合并视图
 * 回落到默认值/另一作用域。
 *
 * 为什么必须跳过 `null`（此前直接写入结果）：Config 各字段都没有合法的 null 值，
 * `null` 只是「unset」标记（见 applyScopedPatch 的说明：写入入口一律把 null 当删除）。
 * 手工编辑过的配置文件里留着一个 `"tools": null` 时，旧行为让它原样进合并视图，
 * 于是 `config.tools.enabled` 变成 null，消费方 `null.includes(...)` 直接 TypeError：
 * 服务端读配置的路径与设置页一起崩——设置页更惨，整页被 ErrorBoundary 换成
 * 「页面渲染出错」，草稿一并丢失，而且每次打开都重演（文件还在）。
 * 嵌套键同理（`"tools": {"enabled": null}`），故这里递归合并普通对象而不是
 * `{...current, ...val}` 一层展开。
 */
function mergeDefined(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const key of Object.keys(patch)) {
    // 自持的原型链键（配置文件里手写/克隆仓库自带的 `"__proto__"`）：赋值会改写
    // 合并结果的原型而非写入键——合并视图凭空多出继承属性，且不可枚举/不可落盘。
    if (isPrototypeKey(key)) continue
    const val = patch[key]
    if (val === null || val === undefined) continue
    const current = target[key]
    if (typeof val === 'object' && !Array.isArray(val) && isPlainObjectValue(current)) {
      // 嵌套层复制后合并：目标对象可能是调用方（如 loadConfigScopes 返回的
      // scopes.global）持有的解析结果，就地改写会污染它。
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

/**
 * usage 下「全局口径」预算键——仅 global 作用域生效。项目作用域写入这些键
 * 会被忽略（作用域收敛）：此前「项目配置里设全局预算无意义但会生效」既造成
 * 双预算语义混乱，又会随 git clone 传播、未被信任门禁拦截。收敛后项目作用域
 * 的这两键不再进入任何合并视图，也不随 clone 影响本机护栏。
 */
const GLOBAL_ONLY_USAGE_KEYS = ['globalMonthlyBudgetUsd', 'globalMonthlyTokenBudget'] as const

/**
 * 项目作用域中「服务端/全局生效、随 git clone 传播有安全风险」的顶层键：整体剥离。
 * `security` 是服务级信任边界（鉴权开关 / token / CORS origin / 首设备窗口）——单进程
 * 多项目架构下不存在「按项目」的安全参数。此前项目配置可静默改写服务端安全参数
 * （如 authEnabled:false、security.token 静态弱 token、allowedOrigins 放宽），且这些键
 * 不在信任门禁的风险 kind（trust.ts summarizeProjectRisk）内，克隆仓库即可无确认生效。
 * 收敛为 global-only：security 仅从全局作用域读取。
 */
const PROJECT_SERVER_ONLY_KEYS = ['security'] as const

/** 从项目作用域原始配置中剥离「服务端/全局」键（security 顶层键 + usage 全局口径预算键）。
 *  浅拷贝，不改入参；无剥离键时原样返回（保持身份，调用方可安全比较）。 */
function stripProjectServerKeys(project: Partial<Config> | undefined): Partial<Config> | undefined {
  if (!project) return project
  let stripped = false
  const next: Record<string, unknown> = { ...(project as Record<string, unknown>) }

  // 顶层「服务端/全局」键整体移除（见 PROJECT_SERVER_ONLY_KEYS）。
  for (const k of PROJECT_SERVER_ONLY_KEYS) {
    if (k in next) {
      delete next[k]
      stripped = true
    }
  }

  // usage 下全局口径预算键移除（仅 global 作用域生效）。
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

/**
 * 返回项目作用域**原始文件**中出现的全局口径预算键名（strip 前的原始内容）。
 * 供设置页告警展示：这些键来自旧版本或手动编辑，加载时已被剥离、不再生效。
 */
function projectGlobalOnlyUsageKeys(projectDir?: string): string[] {
  const raw = readJsonIfExists(join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME))
  const usage = raw?.usage
  if (typeof usage !== 'object' || usage === null || Array.isArray(usage)) return []
  return GLOBAL_ONLY_USAGE_KEYS.filter((k) => k in (usage as Record<string, unknown>))
}

/**
 * 返回项目作用域**原始文件**中出现的 security 子键名（strip 前的原始内容）。
 * 供设置页告警展示：security 是服务端全局参数，随项目配置出现时已被剥离、不再生效。
 */
function projectSecurityKeys(projectDir?: string): string[] {
  const raw = readJsonIfExists(join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME))
  const sec = raw?.security
  if (typeof sec !== 'object' || sec === null || Array.isArray(sec)) return []
  return Object.keys(sec as Record<string, unknown>)
}

/**
 * 读取项目作用域原始文件内容（不剥离 security/全局键）。
 * 供「文件原文」敏感的检查使用——被剥离的键仍可能携带明文密钥（如 security.token），
 * 配置落在 git 仓库内同样要防误提交，不能因键不生效而漏掉警告。
 */
function loadProjectRawScope(projectDir?: string): Partial<Config> | undefined {
  return readJsonIfExists(join(projectDir ?? process.cwd(), '.c0de', CONFIG_FILENAME))
}

/**
 * 读取 global/project 两个作用域的**原始文件内容**（不经 DEFAULT 合并）。
 * 供配置持久化使用：写回某个作用域时只落该作用域应有的键，
 * 避免把合并结果（含默认值与另一作用域的配置）整体序列化进文件。
 * 项目作用域经 stripProjectServerKeys 收敛——security 与全局口径预算键只会从 global 读。
 */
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

/**
 * 递归断言 patch 树中不含非有限数值。JSON 数值文法允许 1e999/1e309——
 * JSON.parse 解析为 ±Infinity，JSON.stringify 落盘为 null：写入通道回显
 * 「已设置」，实际键被静默删除（预算护栏等安全相关键尤其致命）。
 * 三个写入入口（CLI config set、/config 斜杠、REST PATCH）共用本检查，
 * 抛错由各入口转成面向用户/模型的明确错误。
 */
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

/**
 * 校验 providers 列表条目形状。providers 是配置写入的唯一「对象数组」字段，
 * 三个写入入口（CLI config set、/config 斜杠、REST PATCH）都经 applyScopedPatch
 * 汇聚——畸形条目此前被原样落盘/透传：
 *  - null 条目：REST PATCH 的 apiKey 加密映射处 TypeError 500；已落盘的 null
 *    随后让 registry 重建（启动/同步）读 p.name 抛 TypeError，服务无法启动。
 *  - 字符串条目：静默持久化成毒化配置，registry 构建时被跳过——UI 显示已保存，
 *    provider 永不可用。
 *  - baseURL/apiKey 非字符串：registerProviderFromConfig 对 baseURL 调
 *    .replace/.endsWith 抛 TypeError（同步 registry 或下次启动击穿）。
 * 显式拒绝，错误含条目下标供调用方定位。name 兼容注册表读取侧的 _tag 回退
 * （旧版 config.json 格式），但两者都缺则拒绝。
 */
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
  }
}

/**
 * 把 patch 应用到某个作用域的原始配置（scoped patch，null=删除）：
 * - 深合并：嵌套普通对象递归合并，数组整体替换（providers 等列表语义）；
 * - 值为 undefined 的键跳过；
 * - 值为 null 的键从结果中**删除**——作用域内取消覆盖，回落到另一作用域/默认值。
 *   Config 各字段均无合法的 null 值（可选字段用 undefined），null 作为「unset」标记是安全的。
 * 不注入默认值。CLI config set / 服务端 PATCH /api/config 共用。
 */
function applyScopedPatch(
  base: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  assertFiniteNumbers(patch, 'config')
  const result: Record<string, unknown> = { ...(base ?? {}) }
  for (const [key, val] of Object.entries(patch)) {
    // 自持的原型链键（JSON.parse 的 `"__proto__"` 会建成自有键）经普通赋值改写
    // result 的原型而非写入键：配置读起来像「没写」，键又被静默丢弃。跳过。
    if (isPrototypeKey(key)) continue
    if (val === undefined) continue
    if (val === null) {
      delete result[key]
      continue
    }
    // providers 条目形状校验（唯一对象数组字段；畸形条目落盘即毒化配置）。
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

/**
 * 不注入默认值的深合并：仅合并传入对象的自有键。
 * 数组整体替换（providers 等列表语义）；嵌套普通对象递归合并。
 * 用于「patch 合并进某个作用域的原始文件」后再写盘。
 */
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

/** 把 raw JSON 写回指定作用域配置文件（不含默认值）。
 *  - 落盘前对 providers[].apiKey 加密（已带 enc: 前缀/空值透传）——
 *    CLI config set 与 /config 斜杠命令共用此路径，保证「apiKey 不明文落盘」全链路成立。
 *  - 写入后 chmod 600：配置文件可能含 token/加密密钥，默认 0644 同机可读。 */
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
  } catch {
    // 平台不支持（Windows 等）时忽略；内容仍已加密。
  }
}

/** 落盘前的敏感值处理：providers[].apiKey 与 websearch 后端 key 明文 → enc: 加密
 *  （spec §24.2；此前 websearch.tavilyApiKey/braveApiKey 明文落盘，与 provider
 *  apiKey 安全叙事不一致——git 误提交警告会命中它们，加密却不会）。 */
function redactSensitiveOnSave(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(data)) {
    // 原型链键不落盘（赋值会改写 out 的原型，键本身也不会被序列化）。
    if (isPrototypeKey(key)) continue
    if (key === 'providers' && Array.isArray(val)) {
      out[key] = (val as unknown[]).map((p) => {
        if (p === null || typeof p !== 'object') return p
        const apiKey = (p as Record<string, unknown>).apiKey
        if (typeof apiKey === 'string' && apiKey.length > 0 && !isEncryptedSecret(apiKey)) {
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
  // 与 loadConfigScopes 同口径剥离：security 与 usage 全局口径预算键不进合并视图
  // （此前 loadConfig 不剥离，服务启动目录项目的 security/全局预算键会静默生效——
  //  安全键可被克隆仓库无确认改写，全局预算可被项目作用域注入）。
  const projectRaw = readJsonIfExists(projectPath)
  const project = stripProjectServerKeys(projectRaw)
  // 项目配置遗留 security 键（旧版本/手动编辑/克隆仓库自带）→ CLI 侧明示已忽略，
  // 与 Web 设置页 securityWarnings 同口径（stderr 可见，不必等到打开设置页）。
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
  // 同口径：usage 的全局口径预算键同样被剥离——security 有明示而 usage 静默
  // 属口径不对称（用户在项目配置写的全局预算被无声忽略）。复用设置页告警的
  // 同一 key 探测（读原始文件，strip 前），避免第二份过滤逻辑。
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

/**
 * P0-1：配置迁移告警（返回值，供 Web 设置页 warnings 展示；CLI 侧 console.warn
 * 复用）。检测语义翻转/易混淆键：
 *  - tools.enabled: [] —— 旧版含义「启用全部」已改为「禁用全部」（fail-closed），
 *    老用户升级后会静默失去全部工具，必须在 Web 界面可见（不只落在 stderr）。
 *  - slashCommands.enabled: [] —— 旧版含义「全部启用」已同步改为「禁用全部」
 *    （与 tools.enabled 语义统一），升级后斜杠命令将全部失效，须显式引导。
 */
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

/** Config 全部顶层键（DEFAULT_CONFIG + 可选键）。未知顶层键校验与告警共用。
 *  可选键清单单一来源：shared/types/config 的 OPTIONAL_TOP_LEVEL_KEYS（web 导入
 *  校验同源）。 */
const KNOWN_CONFIG_KEYS = new Set<string>([
  ...Object.keys(DEFAULT_CONFIG),
  ...OPTIONAL_TOP_LEVEL_KEYS,
])

/** 收集对象中不属于 Config 顶层键的未知键。 */
function collectUnknownConfigKeys(data: Record<string, unknown> | undefined): string[] {
  if (!data) return []
  return Object.keys(data).filter((k) => !KNOWN_CONFIG_KEYS.has(k))
}

/** 加载配置时对未知顶层键告警（拼写错误/旧版键静默失效的唯一提示）。 */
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

/** setConfigKey 的策略性失败码：各写入入口保留自己的用户文案，仅按码分派。 */
type ConfigSetFailureCode = 'UNKNOWN_TOP_KEY' | 'SECURITY_PROJECT_SCOPE'

type ConfigSetFailure = Error & { code: ConfigSetFailureCode; topKey: string }

function configSetFailure(code: ConfigSetFailureCode, topKey: string): ConfigSetFailure {
  const error = new Error(`config set rejected: ${code} (${topKey})`) as ConfigSetFailure
  error.code = code
  error.topKey = topKey
  return error
}

/** 判定错误是否 setConfigKey 的策略性失败（供入口分派自己的文案）。 */
function isConfigSetFailure(error: unknown): error is ConfigSetFailure {
  if (!(error instanceof Error)) return false
  const code = (error as Partial<ConfigSetFailure>).code
  return code === 'UNKNOWN_TOP_KEY' || code === 'SECURITY_PROJECT_SCOPE'
}

/**
 * 配置键写入的单一核心（CLI `config set` 与斜杠 `/config <key> <value>` 共用，
 * 两入口此前各自拼装且斜杠侧缺顶层键校验——拼写错误的键被静默持久化）：
 * loadConfigScopes → 顶层键校验（拒拼写错误/过时键）→ 项目作用域 security
 * 拒绝 → coerce → applyScopedPatch 最小落盘 → saveConfigScoped。
 *  - 策略性失败（上述两类校验）抛带 code 的 ConfigSetFailure，由各入口转成
 *    自己的用户文案；写入面校验（coerce 非有限数值、providers 畸形条目等）
 *    沿用普通 Error，message 由入口原样透传。
 *  - 信任指纹刷新不在本函数：CLI（ctx.refreshTrust 注入口）与斜杠
 *    （refreshTrustedProjectFingerprint try/catch）机制不同，各自在写入成功后调用。
 * 返回 coerce 后的值（null = unset），供入口回显「已设置/已取消设置」。
 */
async function setConfigKey(
  scope: 'global' | 'project',
  projectDir: string | undefined,
  key: string,
  rawValue: string,
): Promise<unknown> {
  const topKey = key.split('.')[0] ?? ''
  if (!KNOWN_CONFIG_KEYS.has(topKey)) throw configSetFailure('UNKNOWN_TOP_KEY', topKey)
  // 作用域收敛：security 是服务端全局参数，项目作用域写入会被加载时剥离（不生效）。
  // 与其写入一个永不生效的键，不如直接拒绝（与 Web PATCH /api/config 同语义）。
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
  GLOBAL_ONLY_USAGE_KEYS,
  isConfigSetFailure,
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
