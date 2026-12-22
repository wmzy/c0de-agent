import { BUILTIN_AGENTS, createAgentRegistry } from '../core/agents/index.js'
import type { AgentRegistry } from '../core/agents/types.js'
import { DEFAULT_CONFIG, mergeConfig } from '../core/config.js'
import { BUILTIN_WORKFLOWS, createWorkflowRegistry } from '../core/workflows/index.js'
import type { WorkflowRegistry } from '../core/workflows/registry.js'
import type { DB } from '../db/client.js'
import type { Registry } from '../llm/registry.js'
import { createHookRunner, createPluginRegistry } from '../plugins/index.js'
import type { Config } from '../shared/types/config.js'
import { createDefaultRegistry, createDefaultURLRegistry } from '../tools/index.js'
import type { ToolRegistry } from '../tools/types.js'
import { createUpdateScheduler } from '../update/index.js'
import { createAgentManager } from './agent-manager.js'
import { createAskManager } from './ask-manager.js'
import { createBashJobs } from './jobs/bash-jobs.js'
import { createPermissionStore } from './permission/store.js'
import { PTYManager } from './terminal/pty-manager.js'
import type { ServerContext } from './types.js'

type CreateServerContextOptions = {
  db: DB
  config?: Config
  toolRegistry?: ToolRegistry
  llmRegistry: Registry
  cwd?: string
  chatStream?: ServerContext['chatStream']
  agentRegistry?: AgentRegistry
}

function createServerContext(opts: CreateServerContextOptions): ServerContext {
  const config = mergeConfig(opts.config ?? DEFAULT_CONFIG)
  const hookRunner = createHookRunner()
  const agentRegistry =
    opts.agentRegistry ??
    (() => {
      const reg = createAgentRegistry()
      for (const def of BUILTIN_AGENTS) reg.register(def)
      return reg
    })()
  let _workflowRegistry: WorkflowRegistry | undefined
  const bashJobs = createBashJobs()

  return {
    db: opts.db,
    config,
    toolRegistry: opts.toolRegistry ?? createDefaultRegistry(config),
    llmRegistry: opts.llmRegistry,
    urlRegistry: createDefaultURLRegistry({ db: opts.db, bashJobs }),
    hookRunner,
    pluginRegistry: createPluginRegistry(hookRunner),
    agentManager: createAgentManager(),
    askManager: createAskManager(),
    bashJobs,
    permissionStore: createPermissionStore({
      ...(config.permission.timeoutMs !== undefined && config.permission.timeoutMs > 0
        ? { timeoutMs: config.permission.timeoutMs }
        : {}),
      ...(config.permission.expireGraceMs !== undefined && config.permission.expireGraceMs > 0
        ? { expireGraceMs: config.permission.expireGraceMs }
        : {}),
    }),
    permissionMode: config.permission.defaultMode,
    sessionPermissionModes: new Map(),
    sessionModes: new Map(),
    sessionAlwaysAllow: new Map(),
    workflowBusyBySession: new Map(),
    workflowBusyByScope: new Map(),
    projectRegistries: new Map(),
    authToken: undefined,
    agentRegistry,
    get workflowRegistry() {
      if (!_workflowRegistry) {
        _workflowRegistry = createWorkflowRegistry()
        for (const wf of BUILTIN_WORKFLOWS) _workflowRegistry.register(wf)
      }
      return _workflowRegistry
    },
    updateScheduler: createUpdateScheduler({
      checkFn: async () => ({
        hasUpdate: false,
        currentVersion: '0.0.0',
        latestVersion: '0.0.0',
      }),
    }),
    cwd: opts.cwd ?? process.cwd(),
    ptyManager: new PTYManager(),
    ...(opts.chatStream ? { chatStream: opts.chatStream } : {}),
  }
}

export type { CreateServerContextOptions }
export { createServerContext, DEFAULT_CONFIG }
