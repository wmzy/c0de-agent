// src/server/runtime/loop-deps.ts
// Web 宿主的 LoopDeps 组装（主 chat 通道与工作流通道共用）。此前它住在
// routes/workflow-run.ts，导致路由层持有运行时装配、且 chat.ts ↔ workflow-run.ts
// 互相 import（工作流通道反向取 childRunBridge/startHeartbeat）。组装是运行时
// 关注点，放在 server/runtime 下；路由只做请求/SSE 协议。

import type { Config } from '../../core/config.js'
import type { LoopDeps } from '../../core/loop.js'
import { discoverSkills } from '../../core/skills.js'
import type { RegisterChildRun } from '../../core/types.js'
import { createDebugSpawn } from '../../dap/index.js'
import type { Registry } from '../../llm/registry.js'
import { resolveCwdProjectTrusted } from '../../project/index.js'
import { budgetGateEnabled } from '../../session/usage.js'
import { createStreamRuleChecker, discoverStreamRules } from '../../stream-rules/index.js'
import type { AgentManager } from '../agent-manager.js'
import type { ServerContext } from '../types.js'

/**
 * 子 agent run 注册桥接：core 的 registerChildRun → agentManager 槽位。
 * P1：此前子 run（含后台任务）从不注册，暂停/热更新/删除级联/更新影响面
 * 全部绕过它们；core 无 agentManager 引用，桥接由 Web 宿主注入。
 * 返回的注销函数幂等（unregister 对不存在的 key 安全）。
 */
export function childRunBridge(manager: AgentManager): RegisterChildRun {
  return (run) => {
    manager.register({
      sessionId: run.sessionId,
      parentSessionId: run.parentSessionId,
      jobId: run.jobId,
      state: run.state,
      deps: run.deps,
    })
    return () => manager.unregister(run.sessionId)
  }
}

/**
 * LoopDeps 完整字段清单单点组装：主 chat 通道（chat.ts streamAgentRun）与本
 * 工作流通道共用；斜杠副本曾漂移（缺 skills/debugSpawn）。差异全部显式参数化：
 * 执行目录、会话级注册表/配置、权限 checker；chatStream 仅主 chat 通道注入
 * （ctx.chatStream 测试替身，工作流通道用生产默认）。chat.ts dispatchSlashCommand
 * 的 commandCtx.deps 是有意为之的**非完整** LoopDeps（列表/查询类命令消费），
 * 不经此组装。CLI 侧的对应组装在 cli/deps.ts（buildAgentDeps）；两侧的公共
 * 能力清单由 src/server/runtime/loop-deps.test.ts 的键集对齐断言守护。
 */
export async function buildLoopDeps(
  ctx: ServerContext,
  opts: {
    cwd: string
    llmRegistry: Registry
    config: Config
    permission: LoopDeps['permission']
    chatStream?: LoopDeps['chatStream']
  },
): Promise<LoopDeps> {
  // TTSR 流规则：run 启动时发现一次（项目规则需项目当前可信任——与提示词
  // 覆写/插件同 fail-closed 口径；信任指纹已含 .c0de/rules 内容 hash）。
  // 无激活规则时不注入 checker，流收集零开销。
  const projectTrusted = await resolveCwdProjectTrusted(ctx.db, opts.cwd)
  const { rules } = discoverStreamRules(opts.cwd, { projectTrusted })
  return {
    db: ctx.db,
    llmRegistry: opts.llmRegistry,
    toolRegistry: ctx.toolRegistry,
    urlRegistry: ctx.urlRegistry,
    hookRunner: ctx.hookRunner,
    permission: opts.permission,
    config: opts.config,
    agentRegistry: ctx.agentRegistry,
    registerChildRun: childRunBridge(ctx.agentManager),
    cwd: opts.cwd,
    // 技能发现（system prompt ## Loaded Skills 段数据源）。
    skills: discoverSkills(opts.cwd),
    // DAP（spec §21）：Web 宿主注入真实适配器 spawn（与 CLI 同口径）。
    debugSpawn: createDebugSpawn() as LoopDeps['debugSpawn'],
    // send 工具投递通道：桥接 agentManager.steer（runs 表含子 agent run，
    // P1 起子 run 已注册——按 sessionId 即可寻址运行中的任意 agent）。
    steerAgent: (sessionId, message) => {
      const delivered = ctx.agentManager.steer(sessionId, message)
      return {
        delivered,
        detail: delivered
          ? 'The target agent consumes it at its next turn boundary.'
          : 'Target session has no active run (finished, aborted, or never started). Only running agents can receive messages.',
      }
    },
    // P3 成本护栏：会话项目配置任一轴动作为 'pause'/'abort' 时启用预算检查。
    // 具体 pause/abort 由 budgetOverageParts 按超支轴配置动作判定（abort >
    // pause），此处仅注入「启用」门禁——修 P1 双轴动作坍缩（此前 pause 分支
    // 优先，金额=abort+token=pause 等混合配置被静默降级为暂停）。
    ...(budgetGateEnabled(opts.config.usage) ? { budgetPause: true } : {}),
    ...(opts.chatStream ? { chatStream: opts.chatStream } : {}),
    ...(rules.length > 0 ? { streamRuleChecker: createStreamRuleChecker(rules) } : {}),
    // 跨会话记忆注入：backend 存在时 loop 每轮读取（内部有 per-bank 缓存）。
    // 先捕获到局部 const——闭包里再读可选属性会得到 Promise|null 联合类型。
    ...(() => {
      const memoryBackend = ctx.memoryBackend
      return memoryBackend
        ? { loadMemoryContext: (cwd: string) => memoryBackend.loadContext(cwd) }
        : {}
    })(),
  }
}
