import type { SSEStreamingApi } from 'hono/streaming'
import type { Config } from '../../core/config.js'
import type { LoopDeps } from '../../core/loop.js'
import { discoverSkills } from '../../core/skills.js'
import type { RegisterChildRun } from '../../core/types.js'
import { createDebugSpawn } from '../../dap/index.js'
import type { Registry } from '../../llm/registry.js'
import { resolveCwdProjectTrusted } from '../../project/index.js'
import { updateSessionMetadata } from '../../session/session.js'
import { budgetGateEnabled } from '../../session/usage.js'
import { createStreamRuleChecker, discoverStreamRules } from '../../stream-rules/index.js'
import type { AgentManager } from '../agent-manager.js'
import type { ServerContext } from '../types.js'
import { emitSseEvent } from '../util/sse.js'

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
    sessionId?: string
    stream?: SSEStreamingApi
  },
): Promise<LoopDeps> {
  const projectTrusted = await resolveCwdProjectTrusted(ctx.db, opts.cwd)
  const { rules } = discoverStreamRules(opts.cwd, { projectTrusted })
  return {
    db: ctx.db,
    llmRegistry: opts.llmRegistry,
    toolRegistry: ctx.toolRegistry,
    urlRegistry: ctx.urlRegistry,
    bashJobs: ctx.bashJobs,
    hookRunner: ctx.hookRunner,
    promptRegistry: ctx.pluginRegistry.promptRegistry,
    slashRegistry: ctx.pluginRegistry.slashRegistry,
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
    isSessionActive: (sessionId) => ctx.agentManager.get(sessionId) !== undefined,
    persistLoadedTools: async (sessionId, names) => {
      await updateSessionMetadata(ctx.db, sessionId, (meta) => ({ ...meta, loadedTools: names }))
    },
    approvePlan: async (sessionId, plan) => {
      await updateSessionMetadata(ctx.db, sessionId, (meta) => ({
        ...meta,
        plan,
        sessionMode: 'normal',
      }))
      ctx.sessionModes.set(sessionId, 'normal')
    },
    ...(opts.sessionId
      ? {
          sessionMode: () => ctx.sessionModes.get(opts.sessionId as string) ?? 'normal',
          askUser: (
            questions: Parameters<NonNullable<LoopDeps['askUser']>>[0],
            signal?: AbortSignal,
          ) =>
            ctx.askManager.request({
              sessionId: opts.sessionId as string,
              questions,
              ...(signal ? { abort: signal } : {}),
              onRequired: (pending) => {
                if (opts.stream) {
                  void emitSseEvent(opts.stream, 'ask_required', {
                    _tag: 'ask_required',
                    askId: pending.askId,
                    questions: pending.questions,
                  })
                }
              },
              onSettled: (pending) => {
                if (opts.stream) {
                  void emitSseEvent(opts.stream, 'ask_resolved', {
                    _tag: 'ask_resolved',
                    askId: pending.askId,
                  })
                }
              },
            }),
        }
      : {}),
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
