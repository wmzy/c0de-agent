import { bootstrapRuntime } from '../core/bootstrap.js'
import type { LoopDeps } from '../core/loop.js'
import { buildRegistryFromConfig } from '../core/provider-registry.js'
import { createLlmUsageListener } from '../core/side-usage.js'
import { discoverSkills } from '../core/skills.js'
import { createDebugSpawn } from '../dap/index.js'
import type { DB } from '../db/client.js'
import { createSharpshooterBackend, resolveMemorySettings } from '../memory/index.js'
import { budgetGateEnabled } from '../session/usage.js'
import { matchPermissionRules, normalizePermissionRules } from '../shared/permission-rules.js'
import type { Config, PermissionRule } from '../shared/types/config.js'
import type { ToolContext, ToolDef } from '../shared/types/tool.js'
import { createStreamRuleChecker, discoverStreamRules } from '../stream-rules/index.js'
import { createDefaultURLRegistry } from '../tools/index.js'
import { autoAllowChecker } from '../tools/permission.js'
import type { PermissionChecker, PermissionResult } from '../tools/types.js'

/** 权限策略：
 * - 'full-auto'：所有工具无条件放行（print/acp 等非交互模式）。
 * - 'safe'（默认）：只读工具放行，写/执行工具需确认（chat 等 agent 自主执行场景）。 */
type PermissionStrategy = 'full-auto' | 'safe'

/** 真正非交互模式（print/acp）：所有工具无条件放行（命令由用户显式触发）。 */
const fullyAutoApproveChecker: PermissionChecker = {
  check: async (_tool: ToolDef, _input: unknown, _ctx: ToolContext): Promise<PermissionResult> => {
    return { _tag: 'allow' }
  },
  confirm: (_toolCallId: string, _approved: boolean) => {},
}

/**
 * 非交互模式（print）安全策略（P1-6）：ask 工具**直接拒绝**并给出可操作提示
 * （-y 或 serve），而非返回 permission_required 让 LLM 在无确认通道下无限重试。
 * 拒绝原因作为 tool result 交给模型，模型会向用户转述。
 * `allowTools`（--allow 白名单）内的 ask 工具改为放行，提供「全拒 / 全放行」之间的
 * 逐工具粒度；未列出的 ask 工具仍拒绝。
 */
function createNonInteractiveChecker(
  allowTools?: string[],
  rules?: PermissionRule[],
): PermissionChecker {
  const allowSet = new Set(allowTools ?? [])
  return {
    check: async (tool: ToolDef, input: unknown, ctx: ToolContext): Promise<PermissionResult> => {
      // 工具级 deny（permission: 'deny' = 工具被禁用）先于参数级规则，与 server
      // 交互式 checker 同序——否则一条 allow 规则就能把被禁用的工具重新放行。
      if (tool.permission === 'deny') {
        return {
          _tag: 'deny',
          reason: `非交互模式：工具 "${tool.name}" 已被禁用（permission: deny）`,
        }
      }
      // 参数级规则：deny 压过一切；allow 让特定命令/路径免确认（不必 -y 全放）。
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

/** 无白名单的非交互安全策略（保留导出兼容既有调用方）。 */
const nonInteractiveSafeChecker: PermissionChecker = createNonInteractiveChecker()

/** -y / defaultMode=auto 的全放行 checker：仍尊重 deny 规则的硬拒绝。 */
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
  /** 权限策略：'full-auto' 全部放行；'safe' 只读放行、写操作 ask。不传时按
   * config.permission.defaultMode 决定（'auto'→full-auto，'default'→safe）。 */
  permissionStrategy?: PermissionStrategy
  /** --allow 白名单（safe 模式下 ask 工具定向放行）。 */
  allowTools?: string[]
  /** 测试注入 mock chatStream。 */
  chatStream?: LoopDeps['chatStream']
}

/** 权限解析结果：实际放行用的 checker + 入口横幅的「权限水位」描述（P1-1）。
 *  同一决策树产出，横幅与放行不会各自漂移。 */
type ResolvedPermission = {
  checker: PermissionChecker
  /** 用户可见的权限水位描述（chat 入口打印）。 */
  waterLevel: string
}

/** 解析权限水位（显式策略优先，否则回退到 config.permission.defaultMode）。
 *  无 --allow 白名单时返回单例 nonInteractiveSafeChecker（保持对象同一性）；有白名单
 *  时按白名单新建 checker（--allow 只影响 ask 工具的定向放行）。 */
function resolvePermission(
  config: Config,
  strategy?: PermissionStrategy,
  allowTools?: string[],
): ResolvedPermission {
  const listed = allowTools !== undefined && allowTools.length > 0
  const rules = normalizePermissionRules(config.permission.rules)
  const rulesNote = rules.length > 0 ? `；参数级规则 ${rules.length} 条` : ''
  // 定向/默认安全两态共用的结果（--allow 只在 safe 语义下起作用）。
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

/** 组装完整 LoopDeps（默认 safe 放行 + 默认工具注册表）。 */
async function buildAgentDeps(config: Config, opts: BuildDepsOptions): Promise<LoopDeps> {
  // 启动序列（registries → 信任门禁 → 插件 → MCP）单一实现在 core/bootstrap.ts。
  // CLI 侧生命周期差异：MCP stdio 子进程已 unref——CLI 进程退出时 stdin 关闭，
  // MCP 服务器自行退出，故不持有 mcpSessions 做关闭清理。
  const { toolRegistry, llmRegistry, hookRunner, resolvedConfig, projectTrusted } =
    await bootstrapRuntime(opts.cwd, opts.db, { config })
  // sharpshooter 记忆（CLI：短命进程，backend 轻量实例；注入缓存模块级共享）。
  const memoryBackend =
    resolveMemorySettings(resolvedConfig).backend === 'sharpshooter'
      ? createSharpshooterBackend(resolvedConfig, {
          // 侧调用记账：提取按会话归属（会话 + 会话所属项目，进项目预算口径）；
          // 后台整合无归属（null, null）。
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
  const deps: LoopDeps = {
    db: opts.db,
    llmRegistry,
    toolRegistry,
    urlRegistry: createDefaultURLRegistry({ db: opts.db }),
    hookRunner,
    permission: resolvePermission(resolvedConfig, opts.permissionStrategy, opts.allowTools).checker,
    config: resolvedConfig,
    cwd: opts.cwd,
    // 技能发现（system prompt ## Loaded Skills 段数据源）。
    skills: discoverSkills(opts.cwd),
    // DAP（spec §21）：CLI 宿主注入真实适配器 spawn——此前恒报「no debug adapter
    // spawn is wired」。调试会话随进程结束自然消亡（transport 子进程非 unref）。
    debugSpawn: createDebugSpawn() as LoopDeps['debugSpawn'],
    // TTSR 流规则（与 web buildLoopDeps 同口径：项目规则需项目当前可信任，
    // 信任判定复用 bootstrapRuntime 的解析；无规则时零开销）。
    ...(() => {
      const { rules } = discoverStreamRules(opts.cwd, { projectTrusted })
      return rules.length > 0 ? { streamRuleChecker: createStreamRuleChecker(rules) } : {}
    })(),
    // sharpshooter 记忆注入（CLI：短命进程，backend 轻量实例即可）。
    ...(memoryBackend
      ? { loadMemoryContext: (cwd: string) => memoryBackend.loadContext(cwd) }
      : {}),
    ...(opts.chatStream ? { chatStream: opts.chatStream } : {}),
    // P：预算护栏 CLI 变体——print/acp 无恢复 UI，超支中止 run（产出 error）而非
    // 暂停永久挂起。启用判定与 Web 的 budgetPause 同口径（budgetGateEnabled：
    // 金额/token 任一轴动作会阻断，每轮 LLM 请求前检查），仅注入字段不同。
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
