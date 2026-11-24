// Tools package: tool registry, executor, validation, truncation, and builtin tools.

// ── Re-exports from shared ──────────────────────────────────
export type { JSONSchema } from '../shared/types/base.js'
export type { ChatTool } from '../shared/types/llm.js'
export type {
  ToolContext,
  ToolDef,
  ToolExecutor,
  ToolMode,
  ToolPermission,
  ToolResult,
} from '../shared/types/tool.js'
export { bashTool } from './builtin/bash.js'
export { dapTools } from './builtin/dap.js'
export { editTool } from './builtin/edit.js'
export { globTool, globToRegex } from './builtin/glob.js'
export { grepTool } from './builtin/grep.js'
export { kanbanTool } from './builtin/kanban.js'
export { lspRenameTool, lspTool } from './builtin/lsp.js'
export { readTool } from './builtin/read.js'
// ── Builtin tools ───────────────────────────────────────────
export {
  createDefaultURLRegistry,
  createFileResolver,
  createSkillResolver,
} from './builtin/resolvers.js'
export type { TodoInput, TodoItem, TodoPhase, TodoStatus } from './builtin/todo.js'
export { todoTool } from './builtin/todo.js'
export { writeTool } from './builtin/write.js'
export { yieldTool } from './builtin/yield.js'
export { executeTool } from './executor.js'
export { autoAllowChecker, createPermissionChecker } from './permission.js'
// ── Framework ───────────────────────────────────────────────
export {
  createToolRegistry,
  getTool,
  getToolSchemas,
  listTools,
  registerTool,
  registerToolFactory,
} from './registry.js'
export { DEFAULT_TRUNCATE_OPTIONS, truncateOutput } from './truncate.js'
// ── Types ───────────────────────────────────────────────────
export type {
  BashInput,
  EditInput,
  GlobInput,
  GrepInput,
  GrepMatch,
  PermissionChecker,
  PermissionResult,
  ReadInput,
  ToolFactory,
  ToolFactoryContext,
  ToolRegistry,
  TruncateOptions,
  TruncateResult,
  ValidationResult,
  WriteInput,
} from './types.js'
export { validateInput } from './validate.js'
// ── Websearch ───────────────────────────────────────────────
export { formatForLLM, resolveProvider, runWebSearch } from './websearch/index.js'
export type {
  WebSearchProvider,
  WebSearchProviderId,
  WebSearchResponse,
  WebSearchSource,
} from './websearch/types.js'
export { createWebSearchTool } from './websearch/websearch.js'

// ── Default registry ────────────────────────────────────────
import { DEFAULT_CONFIG } from '../core/config.js'
import { createSharpshooterBackend, resolveMemorySettings } from '../memory/index.js'
import { createLearnTool } from '../memory/learn.js'
import type { Config } from '../shared/types/config.js'
import type { ToolDef } from '../shared/types/tool.js'
import { bashTool } from './builtin/bash.js'
import { dapTools } from './builtin/dap.js'
import { editTool } from './builtin/edit.js'
import { globTool } from './builtin/glob.js'
import { grepTool } from './builtin/grep.js'
import { kanbanTool } from './builtin/kanban.js'
import { lspTools } from './builtin/lsp.js'
import { readTool } from './builtin/read.js'
import { sendTool } from './builtin/send.js'
import { taskTool } from './builtin/task.js'
import { todoTool } from './builtin/todo.js'
import { writeTool } from './builtin/write.js'
import { yieldTool } from './builtin/yield.js'
import { createToolRegistry, listTools, registerTool } from './registry.js'
import type { ToolRegistry } from './types.js'
import { createWebSearchTool } from './websearch/websearch.js'

/**
 * Create a registry pre-loaded with builtin tools:
 * read, write, edit, glob, grep, bash, task, todo, websearch, the lsp/lsp_rename
 * pair, and (only when config.debug.enabled) the debug_* DAP set.
 *
 * config.tools.disabled 中的工具**不注册**——registry 层过滤保证两个入口
 * （CLI print / Web chat / /api/tools 列表）统一生效，禁用的工具对 agent 完全不可见。
 * @param config 可选配置；websearch 工具按 config.websearch 构造。省略时用 DEFAULT_CONFIG。
 */
export function createDefaultRegistry(config: Config = DEFAULT_CONFIG) {
  const reg = createToolRegistry()
  const disabled = new Set(config.tools?.disabled ?? [])
  const register = (tool: ToolDef): void => {
    if (!disabled.has(tool.name)) registerTool(reg, tool)
  }
  register(readTool)
  register(writeTool)
  register(editTool)
  register(globTool)
  register(grepTool)
  register(bashTool)
  register(kanbanTool)
  register(taskTool)
  register(todoTool)
  register(yieldTool)
  // send 仅在宿主注入 steerAgent（web run 注册表）时生效：CLI 无 run 跟踪器，
  // execute 内报 not available（与 dap/kanban 的可选钩子口径一致）。
  register(sendTool)
  // learn 工具：memory.backend='sharpshooter' 时注册（轻量 backend 实例——
  // learned.md 落盘与失效信号经模块级共享缓存与 server 单例一致）。
  if (resolveMemorySettings(config).backend === 'sharpshooter') {
    register(createLearnTool(createSharpshooterBackend(config)))
  }
  for (const tool of lspTools) register(tool)
  register(createWebSearchTool(config.websearch))
  // DAP 调试工具族按需注册（7 个工具 schema 常驻是纯 token 开销，且大多数
  // 会话不调试）：debug.enabled=true 才进注册表，对 agent 完全不可见。
  if (config.debug?.enabled === true) {
    for (const tool of dapTools) register(tool)
  }
  return reg
}

/**
 * 解析本轮启用的工具名列表（config.tools.enabled/disabled 双入口统一生效）。
 *
 * 语义（P1-1 修复「空=全部」安全陷阱 + P2 交集收紧）：
 * - explicit（前端显式选择）非 undefined → 与 config.tools.enabled 取交集——
 *   enabled 含 '*' 或未配置时视为无上限（explicit 原样生效）。此前 explicit 完全
 *   覆盖 enabled：config.tools.enabled=[] 的 fail-closed 语义可被请求级 tools
 *   静默绕过，设置页「禁用全部」与实际行为矛盾。
 * - 否则 config.tools.enabled：含 '*'（通配）→ 全部注册工具；
 *   空数组 → 无工具（fail-closed）；否则 → 显式名单。
 * - disabled 恒过滤（registry 已排除，此处兜底）。
 */
export function resolveEnabledToolNames(
  registry: ToolRegistry,
  config: Pick<Config, 'tools'>,
  explicit?: string[],
): string[] {
  const all = listTools(registry).map((t) => t.name)
  const disabled = new Set(config.tools?.disabled ?? [])
  const enabled = config.tools?.enabled
  const enabledIsWildcard = enabled === undefined || (enabled.length > 0 && enabled.includes('*'))
  const base =
    explicit !== undefined
      ? enabledIsWildcard
        ? explicit
        : explicit.filter((n) => enabled.includes(n))
      : enabledIsWildcard
        ? all
        : (enabled ?? [])
  return base.filter((n) => all.includes(n) && !disabled.has(n))
}

/**
 * 依赖「会话绑定项目」的工具：其运行时依赖（如 kanban 的 kanbanStore）由宿主按
 * session.projectId 注入——无项目会话（CLI print 未注册 cwd 等）调用必失败，
 * 只会浪费一轮工具调用。会话无 projectId 时从工具集中剔除。
 */
export const PROJECT_BOUND_TOOLS: ReadonlySet<string> = new Set(['kanban'])
