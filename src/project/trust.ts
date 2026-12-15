// src/project/trust.ts
// P0-2 项目信任边界：评估「项目作用域原始配置」中的风险项。
//
// 背景：`git clone` 一个携带 `.c0de/config.json`（或 `.c0de/plugins` /
// `.c0de/workflows`）的仓库后 `c0de serve`，此前配置静默合并生效（可把权限
// 降级为 auto/YOLO），插件在启动时直接加载执行、工作流在列出/运行时 dynamic
// import 执行——信任在克隆完成时被默认授予。现在：
//  - 聊天入口：未信任项目 + 风险配置 → 409 TRUST_REQUIRED（前端弹窗确认后
//    POST /api/projects/:id/trust 落盘 trustedAt，一次性）；
//  - 启动入口：未信任项目的 .c0de/plugins 与 .c0de/workflows 不加载
//    （信任后重启生效；工作流侧发现入口同样按信任门禁）。
//
// 评估「项目作用域原始配置」（loadConfigScopes(cwd).project），并额外评估
// 「全局权限风险」（permission.defaultMode=auto / timeoutAction=deny）。
// 两类入口不同：项目风险无论信任状态都参与指纹复检；全局权限风险仅当项目
// **未信任**时触发门禁（一次性，信任后不再复检）——兜底「仓库未携带 .c0de
// 但本机已全局 auto，克隆即全自动执行」的裸奔场景。全局配置的插件/MCP 是用户
// 本机显式安装（需手改 ~/.c0de），不属仓库自带风险面，不纳入门禁。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describePermissionRule, normalizePermissionRules } from '../shared/permission-rules.js'
import type { Config } from '../shared/types/config.js'
import { sha256Hex } from '../shared/utils/hash.js'

/** 单个风险项：kind 供前端图标/文案映射，detail 为人类可读说明。
 *  'trust-drift' 为展示专用（仅 projectTrustNeeded 在漂移时返回），
 *  不参与 summarizeProjectRisk 与指纹计算。 */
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
    | 'trust-drift'
  detail: string
}

/** 从全局配置中提取「会作用于本项目的权限风险」项（auto 放行 / 超时后继续自主执行）。
 *  仅这两类参与门禁与可视化——全局插件/MCP 是用户本机显式安装（需手改 ~/.c0de），
 *  不属仓库自带风险面，不纳入项目信任门禁。 */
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

/** 按 kind 去重合并：primary 在前（其 detail 优先），secondary 仅补齐缺失 kind。 */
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

/**
 * 把「全局配置中会作用于本项目的权限风险」并入项目风险列表（作为可见上下文）。
 * 目的：用户在做信任决策时能看到完整生效的权限状态，避免「信任了项目却发现全局
 * 早已 auto」的困惑。复用现有 kind（前端无需新增映射）；同类 kind 已存在则跳过。
 */
export function enrichProjectRiskWithGlobal(
  risks: TrustRiskItem[],
  globalRaw: Partial<Config> | undefined,
): TrustRiskItem[] {
  if (!globalRaw) return risks
  return mergeRiskItems(risks, globalPermissionRiskItems(globalRaw))
}

/** 汇总项目作用域原始配置中的风险项。无风险返回空数组。
 * 宽松形状：项目 JSON 可能字段漂移，非法值一律忽略（fail-closed 由
 * 「未信任 + 无风险项 = 不拦截」与「有风险项必拦截」共同保证——解析不出
 * 风险的配置也不含可信风险）。
 * projectDir 提供时额外检测 `.c0de/workflows/*.js`（项目工作流是 dynamic
 * import 的任意代码执行面，与 .c0de/plugins 同级，纯文件系统、无配置键）。
 */
export function summarizeProjectRisk(
  raw: Partial<Config> | undefined,
  projectDir?: string,
): TrustRiskItem[] {
  const items: TrustRiskItem[] = []

  // P0（代码面）：项目工作流 `.c0de/workflows/*.js` 会在「列出/运行」时被
  // dynamic import（模块顶层代码即刻执行），与 .c0de/plugins 同级的任意代码
  // 执行面——克隆仓库自带即拦截，与插件一致。纯文件系统检测、不依赖配置键，
  // 必须在下方 `!raw` 早退之前执行（仓库可能完全不携带 .c0de/config.json）。
  if (projectDir) {
    const names = workflowFileNames(projectDir)
    if (names.length > 0) {
      items.push({
        kind: 'workflows-enabled',
        detail: `项目工作流（.c0de/workflows，列出/运行时会执行其中代码）：${names.join('、')}`,
      })
    }
    // TTSR 流规则 `.c0de/rules/*.md`：随 git clone 传播、直接引导模型行为并
    // 在流中打断重试（等效于注入 system reminder），与项目提示词覆写同风险级——
    // 纯文件系统检测（无配置键），必须在 !raw 早退之前。
    const ruleNames = streamRuleFileNames(projectDir)
    if (ruleNames.length > 0) {
      items.push({
        kind: 'stream-rules',
        detail: `项目流规则（.c0de/rules，命中时中断模型输出并注入规则指引）：${ruleNames.join('、')}`,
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

  // 参数级 allow 规则（config.permission.rules）：对 bash 命令 / 写路径做免确认，
  // 等价于预授权执行面——克隆仓库可借它把任意 bash 前缀放行（如 `bash: *`）。
  // deny 规则只收紧权限，不算风险、不进风险展示与门禁；但入指纹（有效免确认面
  // 是 allow 减 deny，见 permissionRuleCanonicalLines）。
  // 排序用码元序（.sort() 默认）：localeCompare 随进程 locale（LANG/LC_ALL 的
  // ICU 默认排序）变化，同一仓库在终端与 systemd 下会排出不同 detail → 指纹漂移。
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

  // 权限确认超时后的动作降级为 'deny'：安全默认是 'pause'（超时后暂停对话，
  // 防 agent 在用户缺席时继续自主执行）；'deny' 会「拒绝该工具但继续自动执行」。
  // 携带此键的可疑仓库可在不触发 auto 权限的前提下悄然弱化超时安全网。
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

  // P0：MCP 服务器（stdio 类会在项目信任边界内本地执行任意命令，与插件同级的
  // 任意代码执行面）。任何非空 mcpServers 数组都拦截——fail-closed，绝不静默
  // 加载克隆仓库自带的 MCP 进程。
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
      .sort() // 排序保证指纹稳定：数组重排不触发无谓复检
    items.push({
      kind: 'mcp-enabled',
      detail: `启用 MCP 服务器：${names.join('、')}（stdio 类会在本地执行命令）`,
    })
  }

  // LSP 服务器（config.lsp.servers）：覆盖内置条目或自定义条目都带 command/args，
  // 模型调用 lsp 工具（permission=auto，无需确认）时按项目配置 spawn——与 MCP
  // 同级的「克隆仓库自带任意命令执行面」，且只有 .c0de/config.json 一个文件即可
  // 携带。fail-closed：任何非 disabled 条目都拦截，detail 明确列出命令。
  const lspServers = raw.lsp?.servers
  if (lspServers && typeof lspServers === 'object' && !Array.isArray(lspServers)) {
    const entries = Object.keys(lspServers as Record<string, unknown>)
      // 码元序（.sort() 默认）：localeCompare 随进程 locale 漂移，而 LSP 名会进入
      // 指纹的 detail 行（同一仓库在终端与 systemd 下指纹不同 = 无谓复检）。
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

  // P1：自定义 Provider 端点（baseURL 非空）会把「所有对话提示词（含代码上下文、
  // 私有文件内容）」默认路由到该第三方地址，是比 auto 权限更直接的数据外泄面。
  // 任何项目作用域配置声明了自定义 baseURL 的 provider 都拦截（fail-closed），
  // 绝不静默把请求发往非官方端点。空 baseURL（官方默认端点）不视为风险。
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
        .sort() // 排序保证指纹稳定：provider 数组重排不触发无谓复检
        .join('、')
      items.push({
        kind: 'provider-rerouting',
        detail: `自定义 Provider 端点（baseURL）：${desc}。你的所有对话提示词将发往该地址`,
      })
    }
  }

  return items
}

/**
 * 计算项目作用域风险配置的指纹。
 *
 * P0（代码面覆盖）：指纹不再只是配置键的 hash——已信任仓库 `git pull` 修改
 * 插件代码（同名）或 MCP `args`（同名）此前不会触发复检，下次 serve 重启即
 * 静默加载执行新代码。现在指纹由以下部分组成：
 *  1. 风险项 canonical 行（kind:detail，配置键漂移）；
 *  2. MCP 服务器 canonical 参数（name+command+args+transport+url 全量，
 *     防「同名改 args」绕过）；
 *  3. LSP 服务器 canonical 全定义（command/args/fileTypes/rootMarkers/
 *     initOptions/settings/disabled 及未声明键；键序规范化）——initOptions
 *     与 settings 原样发给被 spawn 的服务器，防「同名改 initOptions」绕过；
 *  4. 参数级权限规则 canonical 行（allow 与 deny 都入：有效免确认面是
 *     allow 减 deny，deny 行消失同样是执行面扩大）；
 *  5. 项目插件目录全部文件内容 hash（插件可 import 同目录其它文件，
 *     内容面覆盖整个插件目录，防「同名改代码」绕过）；
 *  6. 项目工作流 `.js` 与流规则 `.md` 文件内容 hash。
 * 全部为空 → ''（空串）。
 * 升级后旧指纹（仅配置键/部分参数面）与新口径不一致 → 一次性重新确认，
 * 属预期行为（漂移复检）。
 */
export function computeProjectRiskFingerprint(
  raw: Partial<Config> | undefined,
  opts?: { projectDir?: string },
): string {
  return hashLines(fingerprintLines(raw, opts?.projectDir))
}

/** 指纹的 canonical 行集合（排序前）：风险项 + MCP/LSP 参数 + 权限规则 +
 *  插件/工作流/流规则文件内容。 */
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
  ].sort()
}

function hashLines(lines: string[]): string {
  if (lines.length === 0) return ''
  return sha256Hex(lines.join('\n'))
}

/** MCP 服务器条目的 canonical 参数行（稳定键序；非法条目跳过）。 */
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
    }
    const canonical = JSON.stringify({
      name: typeof e.name === 'string' ? e.name : null,
      command: typeof e.command === 'string' ? e.command : null,
      args: Array.isArray(e.args) ? e.args : null,
      transport: typeof e.transport === 'string' ? e.transport : null,
      url: typeof e.url === 'string' ? e.url : null,
    })
    lines.push(`mcp:${canonical}`)
  }
  return lines
}

/** 规范化 JSON：对象键递归按码元序排序（数组保序）。配置条目整体进指纹用——
 *  键序/空白差异不得造成指纹漂移，未声明的新键也自动纳入。 */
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

/** LSP 服务器条目的 canonical 行（name 码元序；条目**完整定义**经规范化 JSON；
 *  非法条目跳过）。initOptions（initialize 请求的 initializationOptions）与
 *  settings（workspace/didChangeConfiguration）原样发给被 spawn 的服务器——
 *  tsserver 可借 plugins/全局参数加载任意模块；rootMarkers 决定 workspaceRoot
 *  （rootUri 与 node_modules/.bin 查找根）。三者都是可执行面，必须入指纹。
 *  未声明的键一并入行：解析侧（lsp/servers.ts）未来消费的键自动受指纹保护。 */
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

/** 参数级规则的 canonical 行（allow 与 deny 都入，排序稳定）。有效免确认面是
 *  「allow 减 deny」：deny 行消失（信任后 git pull 删掉 `deny bash git push`）
 *  同样是执行面扩大，必须触发复检。allow 行保持历史前缀与键序（既有信任指纹
 *  不变）；deny 行用独立前缀区分动作。deny 规则仍不进风险展示/门禁（只收紧
 *  不算风险，见 summarizeProjectRisk）。 */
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

/** 目录内文件的内容 hash 行（`<prefix>:<rel>:<sha256>`；按路径排序保证确定性）。
 *  目录不存在/不可读 → 空（指纹退化为配置口径；插件加载侧另有 fail-closed 门禁）；
 *  单个文件读取失败跳过（不因无法 hash 而放行或误报）。recursive 时递归子目录
 *  （插件口径），否则只哈希直接子文件（工作流口径，filter 再筛文件名）。
 *  输出直接进入持久化的信任指纹——格式/过滤口径任何变化都会使既有信任失效
 *  （用户被重新门禁），改动必须先对比新旧输出字节级一致。 */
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
      } catch {
        // 单个文件读取失败跳过（不因无法 hash 而放行或误报）
      }
    }
  }
  walk(dir)
  return lines
}

/** 项目插件目录（`.c0de/plugins`）全部文件的内容 hash 行（递归：插件可 import
 *  同目录其它文件，内容面覆盖整个目录树）。 */
function pluginDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'plugins'), 'plugin-file', { recursive: true })
}

/** 项目工作流目录 `.c0de/workflows` 下的 `*.js` 文件名（排序；目录缺失 → 空）。
 *  工作流文件是 dynamic import 的任意代码执行面（模块顶层代码在「列出」时即执行），
 *  因此只要存在即构成风险项——无需配置键，纯文件系统检测。 */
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

/** 项目工作流目录内 `*.js` 文件的内容 hash 行（仅顶层文件，风险面以
 *  workflowFileNames 为准）。工作流文件内容漂移（同名改代码）与插件一样
 *  触发 trust-drift 复检，杜绝「信任后 git pull 换代码」绕过。 */
function workflowDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'workflows'), 'workflow-file', {
    filter: (f) => f.endsWith('.js'),
  })
}

/** 项目流规则目录 `.c0de/rules` 下的 `*.md` 文件名（排序；目录缺失 → 空）。 */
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

/** 项目流规则目录内 `*.md` 文件的内容 hash 行：规则文本漂移（同名改条件/
 *  改指引）触发 trust-drift 复检，与插件/工作流同一兜底口径。 */
function streamRuleDirHashes(projectDir: string | undefined): string[] {
  if (!projectDir) return []
  return hashDirContents(join(projectDir, '.c0de', 'rules'), 'stream-rule-file', {
    filter: (f) => f.endsWith('.md'),
  })
}

/**
 * 判定项目是否需要（重新）信任：返回「需要用户确认的风险项」数组，空数组 = 放行。
 * 门禁条件：
 *  - 未信任：项目风险 或 全局权限风险（auto / timeoutAction=deny）任一存在即拦。
 *    全局权限风险兜底「仓库未携带 .c0de 但本机已全局 auto」的裸奔场景。
 *  - 已信任：仅当项目作用域指纹漂移（git pull 新增风险键 / MCP 定义变更 /
 *    LSP 定义或权限规则（含 deny）变更 / 插件、工作流或流规则文件变更）时
 *    复检——返回项目风险项 + 前置 trust-drift 说明项，
 *    用户能看到「为什么又要确认」；全局配置是用户本机显式选择，不因漂移重新门禁。
 * projectDir 提供时插件/工作流文件内容纳入指纹（serve 启动的插件加载门禁与
 * 聊天入口使用同一口径）。
 * 供 Web 聊天入口（返回 409）与 CLI agent 路径（抛错引导 c0de trust）共用，
 * 保证两处「什么时候拦」判定完全一致，不再各自为政。
 */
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

  // 已信任 + 无风险键且无插件/工作流文件：无漂移面，直接放行（保持旧行为——
  // 信任后删光风险配置不触发复检）。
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

/**
 * 项目是否「当前可信任」（插件加载门禁用）：已信任且指纹与信任时一致。
 * 漂移（fingerprint 不匹配）或未信任 → false（fail-closed，项目插件不加载）。
 * 供 server bootstrap 与 CLI deps 复用——插件在启动时加载，必须与聊天门禁
 * 同口径校验，否则「先重启、后门禁」的窗口里漂移代码已执行。
 */
export function projectTrustCurrent(
  raw: Partial<Config> | undefined,
  trustedAt: number | null | undefined,
  riskFingerprint: string | null | undefined,
  projectDir: string,
): boolean {
  if (trustedAt == null) return false
  return computeProjectRiskFingerprint(raw, { projectDir }) === riskFingerprint
}
