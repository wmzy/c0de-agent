import { bootstrapRuntime } from '../core/bootstrap.js'
import type { LoopDeps } from '../core/loop.js'
import { buildRegistryFromConfig } from '../core/provider-registry.js'
import { createLlmUsageListener } from '../core/side-usage.js'
import { discoverSkills } from '../core/skills.js'
import { createDebugSpawn } from '../dap/index.js'
import type { DB } from '../db/client.js'
import { createSharpshooterBackend, resolveMemorySettings } from '../memory/index.js'
import { createBashJobs } from '../server/jobs/bash-jobs.js'
import { updateSessionMetadata } from '../session/session.js'
import { budgetGateEnabled } from '../session/usage.js'
import { matchPermissionRules, normalizePermissionRules } from '../shared/permission-rules.js'
import type { Config, PermissionRule } from '../shared/types/config.js'
import type { ToolContext, ToolDef } from '../shared/types/tool.js'
import { createStreamRuleChecker, discoverStreamRules } from '../stream-rules/index.js'
import { createDefaultURLRegistry } from '../tools/index.js'
import { autoAllowChecker } from '../tools/permission.js'
import type { PermissionChecker, PermissionResult } from '../tools/types.js'

type PermissionStrategy = 'full-auto' | 'safe'

const fullyAutoApproveChecker: PermissionChecker = {
  check: async (_tool: ToolDef, _input: unknown, _ctx: ToolContext): Promise<PermissionResult> => {
    return { _tag: 'allow' }
  },
  confirm: (_toolCallId: string, _approved: boolean) => {},
}

function createNonInteractiveChecker(
  allowTools?: string[],
  rules?: PermissionRule[],
): PermissionChecker {
  const allowSet = new Set(allowTools ?? [])
  return {
    check: async (tool: ToolDef, input: unknown, ctx: ToolContext): Promise<PermissionResult> => {
      if (tool.permission === 'deny') {
        return {
          _tag: 'deny',
          reason: `非交互模式：工具 "${tool.name}" 已被禁用（permission: deny）`,
        }
      }
      const ruleDecision = matchPermissionRules(rules ?? [], tool.name, input, ctx.cwd)
      if (ruleDecision === 'deny') {
        return { _tag: 'deny', reason: `非交互模式：工具 "${tool.name}" 被权限规则拒绝` }
      }
      if (ruleDecision === 'allow') return { _tag: 'allow' }
      const result = await autoAllowChecker.check(tool, input, ctx)
      if (result._tag === 'ask') {
        if (allowSet.has(tool.name)) return { _tag: 'allow' }
        return {
          _tag: 'deny',
          reason: `非交互模式：工具 "${tool.name}" 需要确认。请加 -y 全量放行、--allow <工具名> 定向放行，或使用 c0de serve 交互确认`,
        }
      }
      return result
    },
    confirm: autoAllowChecker.confirm,
  }
}

const nonInteractiveSafeChecker: PermissionChecker = createNonInteractiveChecker()

function createFullAutoChecker(rules?: PermissionRule[]): PermissionChecker {
  return {
    check: async (tool, input, ctx) => {
      if (matchPermissionRules(rules ?? [], tool.name, input, ctx.cwd) === 'deny') {
        return { _tag: 'deny', reason: `工具 "${tool.name}" 被权限规则拒绝（规则优先于 -y）` }
      }
      return { _tag: 'allow' }
    },
    confirm: (_toolCallId: string, _approved: boolean) => {},
  }
}

type BuildDepsOptions = {
  db: DB
  cwd: string
  permissionStrategy?: PermissionStrategy
  allowTools?: string[]
  chatStream?: LoopDeps['chatStream']
}

type ResolvedPermission = {
  checker: PermissionChecker
  waterLevel: string
}

function resolvePermission(
  config: Config,
  strategy?: PermissionStrategy,
  allowTools?: string[],
): ResolvedPermission {
  const listed = allowTools !== undefined && allowTools.length > 0
  const rules = normalizePermissionRules(config.permission.rules)
  const rulesNote = rules.length > 0 ? `；参数级规则 ${rules.length} 条` : ''
  const targeted: ResolvedPermission =
    listed || rules.length > 0
      ? {
          checker: createNonInteractiveChecker(allowTools, rules),
          waterLevel: listed
            ? `只读自动放行，写/执行工具定向放行：${(allowTools ?? []).join(', ')}（其余写工具将被拒绝）${rulesNote}`
            : `只读工具自动放行，写/执行工具默认拒绝${rulesNote}`,
        }
      : {
          checker: nonInteractiveSafeChecker,
          waterLevel:
            '只读工具自动放行，写/执行工具将被拒绝（非交互）。加 -y 全量放行或 --allow <工具> 定向放行',
        }
  if (strategy === 'full-auto') {
    return {
      checker: rules.length > 0 ? createFullAutoChecker(rules) : fullyAutoApproveChecker,
      waterLevel: `全部工具自动放行（-y）${rulesNote}`,
    }
  }
  if (strategy === 'safe') return targeted
  if (config.permission.defaultMode === 'auto') {
    return {
      checker: rules.length > 0 ? createFullAutoChecker(rules) : fullyAutoApproveChecker,
      waterLevel: `全部工具自动放行（permission.defaultMode=auto）${rulesNote}`,
    }
  }
  return targeted
}

async function buildAgentDeps(config: Config, opts: BuildDepsOptions): Promise<LoopDeps> {
  const { toolRegistry, llmRegistry, hookRunner, pluginRegistry, resolvedConfig, projectTrusted } =
    await bootstrapRuntime(opts.cwd, opts.db, { config })
  const memoryBackend =
    resolveMemorySettings(resolvedConfig).backend === 'sharpshooter'
      ? createSharpshooterBackend(resolvedConfig, {
          usageListenerFor: (sessionId, projectId) =>
            createLlmUsageListener({
              db: opts.db,
              sessionId,
              projectId,
              registry: llmRegistry,
              domain: 'memory',
            }),
        })
      : undefined
  const bashJobs = createBashJobs()
  const deps: LoopDeps = {
    db: opts.db,
    llmRegistry,
    toolRegistry,
    urlRegistry: createDefaultURLRegistry({ db: opts.db, bashJobs }),
    bashJobs,
    hookRunner,
    promptRegistry: pluginRegistry.promptRegistry,
    slashRegistry: pluginRegistry.slashRegistry,
    permission: resolvePermission(resolvedConfig, opts.permissionStrategy, opts.allowTools).checker,
    config: resolvedConfig,
    cwd: opts.cwd,
    skills: discoverSkills(opts.cwd, { projectTrusted }),
    debugSpawn: createDebugSpawn() as LoopDeps['debugSpawn'],
    approvePlan: async (sessionId, plan) => {
      await updateSessionMetadata(opts.db, sessionId, (meta) => ({
        ...meta,
        plan,
        sessionMode: 'normal',
      }))
    },
    persistLoadedTools: async (sessionId, names) => {
      await updateSessionMetadata(opts.db, sessionId, (meta) => ({ ...meta, loadedTools: names }))
    },
    ...(() => {
      const { rules } = discoverStreamRules(opts.cwd, { projectTrusted })
      return rules.length > 0 ? { streamRuleChecker: createStreamRuleChecker(rules) } : {}
    })(),
    ...(memoryBackend
      ? { loadMemoryContext: (cwd: string) => memoryBackend.loadContext(cwd) }
      : {}),
    ...(opts.chatStream ? { chatStream: opts.chatStream } : {}),
    ...(budgetGateEnabled(resolvedConfig.usage) ? { budgetAbort: true } : {}),
  }
  return deps
}

export type { BuildDepsOptions, PermissionStrategy, ResolvedPermission }
export {
  buildAgentDeps,
  buildRegistryFromConfig,
  fullyAutoApproveChecker,
  nonInteractiveSafeChecker,
  resolvePermission,
}
