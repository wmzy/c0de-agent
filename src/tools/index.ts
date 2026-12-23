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
export { askTool } from './builtin/ask.js'
export { bashTool } from './builtin/bash.js'
export { bashJobTool } from './builtin/bash-job.js'
export { dapTools } from './builtin/dap.js'
export { editTool } from './builtin/edit.js'
export { evalTool } from './builtin/eval.js'
export { globTool, globToRegex } from './builtin/glob.js'
export { grepTool } from './builtin/grep.js'
export { kanbanTool } from './builtin/kanban.js'
export { loadToolsTool } from './builtin/load-tools.js'
export { lspRenameTool, lspTool } from './builtin/lsp.js'
export { proposePlanTool } from './builtin/plan.js'
export { readTool } from './builtin/read.js'
export { recallTool } from './builtin/recall.js'
export {
  createDefaultURLRegistry,
  createFileResolver,
  createProcResolver,
  createSkillResolver,
} from './builtin/resolvers.js'
export type { TodoInput, TodoItem, TodoPhase, TodoStatus } from './builtin/todo.js'
export { todoTool } from './builtin/todo.js'
export { writeTool } from './builtin/write.js'
export { yieldTool } from './builtin/yield.js'
export { executeTool } from './executor.js'
export { autoAllowChecker, createPermissionChecker } from './permission.js'
export {
  createToolRegistry,
  getTool,
  getToolSchemas,
  listTools,
  registerTool,
  registerToolFactory,
} from './registry.js'
export { DEFAULT_TRUNCATE_OPTIONS, truncateOutput } from './truncate.js'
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
export { formatForLLM, resolveProvider, runWebSearch } from './websearch/index.js'
export type {
  WebSearchProvider,
  WebSearchProviderId,
  WebSearchResponse,
  WebSearchSource,
} from './websearch/types.js'
export { createWebSearchTool } from './websearch/websearch.js'

import { DEFAULT_CONFIG } from '../core/config.js'
import { createSharpshooterBackend, resolveMemorySettings } from '../memory/index.js'
import { createLearnTool } from '../memory/learn.js'
import type { Config } from '../shared/types/config.js'
import type { ToolDef } from '../shared/types/tool.js'
import { askTool } from './builtin/ask.js'
import { bashTool } from './builtin/bash.js'
import { bashJobTool } from './builtin/bash-job.js'
import { dapTools } from './builtin/dap.js'
import { editTool } from './builtin/edit.js'
import { evalTool } from './builtin/eval.js'
import { globTool } from './builtin/glob.js'
import { grepTool } from './builtin/grep.js'
import { kanbanTool } from './builtin/kanban.js'
import { loadToolsTool } from './builtin/load-tools.js'
import { lspTools } from './builtin/lsp.js'
import { proposePlanTool } from './builtin/plan.js'
import { readTool } from './builtin/read.js'
import { recallTool } from './builtin/recall.js'
import { sendTool } from './builtin/send.js'
import { taskTool } from './builtin/task.js'
import { todoTool } from './builtin/todo.js'
import { writeTool } from './builtin/write.js'
import { yieldTool } from './builtin/yield.js'
import { createToolRegistry, listTools, registerTool } from './registry.js'
import type { ToolRegistry } from './types.js'
import { createWebSearchTool } from './websearch/websearch.js'

export function createDefaultRegistry(config: Config = DEFAULT_CONFIG) {
  const reg = createToolRegistry()
  const disabled = new Set(config.tools?.disabled ?? [])
  const register = (tool: ToolDef): void => {
    if (!disabled.has(tool.name)) registerTool(reg, tool)
  }
  register(askTool)
  register(loadToolsTool)
  register(proposePlanTool)
  register(readTool)
  register(recallTool)
  register(writeTool)
  register(editTool)
  register(evalTool)
  register(globTool)
  register(grepTool)
  register(bashTool)
  register(bashJobTool)
  register(kanbanTool)
  register(taskTool)
  register(todoTool)
  register(yieldTool)
  register(sendTool)
  if (resolveMemorySettings(config).backend === 'sharpshooter') {
    register(createLearnTool(createSharpshooterBackend(config)))
  }
  for (const tool of lspTools) register(tool)
  register(createWebSearchTool(config.websearch))
  if (config.debug?.enabled === true) {
    for (const tool of dapTools) register(tool)
  }
  return reg
}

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

export const PROJECT_BOUND_TOOLS: ReadonlySet<string> = new Set(['kanban'])
