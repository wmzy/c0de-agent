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
    skills: discoverSkills(opts.cwd, { projectTrusted }),
    debugSpawn: createDebugSpawn() as LoopDeps['debugSpawn'],
    steerAgent: (sessionId, message) => {
      const delivered = ctx.agentManager.steer(sessionId, message)
      return {
        delivered,
        detail: delivered
          ? 'The target agent consumes it at its next turn boundary.'
          : 'Target session has no active run (finished, aborted, or never started). Only running agents can receive messages.',
      }
    },
    ...(budgetGateEnabled(opts.config.usage) ? { budgetPause: true } : {}),
    ...(opts.chatStream ? { chatStream: opts.chatStream } : {}),
    ...(rules.length > 0 ? { streamRuleChecker: createStreamRuleChecker(rules) } : {}),
    ...(() => {
      const memoryBackend = ctx.memoryBackend
      return memoryBackend
        ? { loadMemoryContext: (cwd: string) => memoryBackend.loadContext(cwd) }
        : {}
    })(),
  }
}
