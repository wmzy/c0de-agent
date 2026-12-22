import { appendMessage, buildTaskNotification } from '../../session/message.js'
import {
  appendPendingSubagentNotice,
  createSession,
  updateSessionLastRun,
} from '../../session/session.js'
import { generateId } from '../../shared/index.js'
import type { AgentEvent, AgentState } from '../../shared/types/agent.js'
import type { JSONSchema } from '../../shared/types/base.js'
import type { Session } from '../../shared/types/message.js'
import type { SubAgentRequest, SubAgentResult } from '../../shared/types/tool.js'
import { errorMessage, headChars } from '../../shared/utils/string.js'
import { createYieldTool } from '../../tools/builtin/yield.js'
import { abortAgent, createAgent, runAgent } from '../agent.js'
import { mapWithConcurrencyLimit } from '../agents/parallel.js'
import { getLogger } from '../logger.js'
import type { LoopDeps } from '../loop.js'
import {
  applyPatchToParent,
  captureDeltaPatch,
  createWorktree,
  removeWorktree,
} from '../worktree.js'
import { collectAssistantText } from './stream-collect.js'

const logger = getLogger('core.subagent')

export async function runSubAgent(
  deps: LoopDeps,
  parent: AgentState,
  request: SubAgentRequest,
): Promise<SubAgentResult> {
  if (!deps.agentRegistry) {
    return { _tag: 'error', error: 'task tool unavailable: no agent registry is wired' }
  }
  const def = deps.agentRegistry.get(request.agentType)
  if (!def) {
    return {
      _tag: 'error',
      error: `Unknown agent type: ${request.agentType} is not a valid agent type`,
    }
  }

  const title =
    request.description?.trim() ||
    `Sub-agent (${request.agentType}): ${headChars(request.prompt, 60)}`
  const childId = generateId()
  const yielded: unknown[] = []

  deps._subagentEventSink?.({
    _tag: 'subagent_start',
    childId,
    agentType: request.agentType,
    description: request.description ?? '',
    background: request.background ?? false,
    model: request.model ?? def.model ?? parent.config.model,
    startedAt: Date.now(),
  })

  let childSession: Session
  try {
    childSession = await createSession(
      deps.db,
      title,
      parent.session.projectId ?? undefined,
      request.agentType,
      parent.session.source ?? undefined,
      parent.session.id,
      undefined,
      undefined,
      deps.hookRunner,
    )
  } catch (e) {
    return { _tag: 'error', error: errorMessage(e) }
  }

  let worktreePath: string | undefined
  if (def.isolated) {
    try {
      worktreePath = await createWorktree(deps.cwd, `subagent-${childSession.id}`)
    } catch (e) {
      logger.warn(
        `[subagent] worktree creation failed, falling back to shared cwd: ${errorMessage(e)}`,
      )
    }
  }
  const childCwd = worktreePath ?? deps.cwd

  const parentDepth = deps._subagentDepth ?? 0
  const childDepth = parentDepth + 1
  const declaredTools = def.tools
    ? def.tools.filter((t) => parent.config.tools.includes(t))
    : parent.config.tools
  const maxRec = def.maxRecursion ?? 0
  const baseTools = childDepth > maxRec ? declaredTools.filter((t) => t !== 'task') : declaredTools
  const childTools = Array.from(new Set([...baseTools, 'yield']))
  const childConfig = {
    ...parent.config,
    systemPrompt: def.systemPrompt,
    agentRolePrompt: undefined,
    tools: childTools,
    ...(def.model ? { model: def.model } : {}),
    ...(request.model ? { model: request.model } : {}),
  }

  const childToolRegistry = {
    tools: new Map(deps.toolRegistry.tools),
    factories: deps.toolRegistry.factories,
  }
  childToolRegistry.tools.set('yield', createYieldTool(def.outputSchema as JSONSchema | undefined))
  const childDeps: LoopDeps = {
    ...deps,
    cwd: childCwd,
    toolRegistry: childToolRegistry,
    _subagentYieldCollector: (data: unknown) => {
      yielded.push(data)
    },
    _subagentDepth: childDepth,
  }

  const childState = await createAgent(childSession, childConfig, childDeps)
  childState.budgetPauseTriggered = parent.budgetPauseTriggered

  const onParentAbort = (): void => abortAgent(childState)
  if (parent.abortController.signal.aborted) {
    abortAgent(childState)
  } else {
    parent.abortController.signal.addEventListener('abort', onParentAbort, { once: true })
  }

  const unregisterChild = deps.registerChildRun?.({
    sessionId: childSession.id,
    parentSessionId: parent.session.id,
    ...(request.background ? { jobId: childSession.id } : {}),
    state: childState,
    deps: childDeps,
  })

  const runBody = async (): Promise<SubAgentResult> => {
    try {
      return await runChildBody(childState, childDeps, childSession, title, worktreePath)
    } finally {
      parent.abortController.signal.removeEventListener('abort', onParentAbort)
      unregisterChild?.()
    }
  }

  const runChildBody = async (
    childState: AgentState,
    childDeps: LoopDeps,
    childSession: Session,
    title: string,
    worktreePath: string | undefined,
  ): Promise<SubAgentResult> => {
    const childPrompt = request.context
      ? `CONTEXT\n${request.context}\n\nASSIGNMENT\n${request.prompt}`
      : request.prompt
    const events: AgentEvent[] = []
    let errMsg: string | null = null
    try {
      for await (const ev of runAgent(
        childState,
        [{ _tag: 'text', text: childPrompt }],
        childDeps,
      )) {
        events.push(ev)
        if (ev._tag === 'tool_call_start') {
          deps._subagentEventSink?.({
            _tag: 'subagent_progress',
            childId,
            toolName: ev.tool,
            status: 'running',
          })
        }
      }
      for (const ev of events) {
        if (ev._tag === 'error') {
          const e = ev.error
          errMsg = e._tag === 'unexpected' || e._tag === 'provider' ? e.message : e._tag
        }
      }
    } catch (e) {
      errMsg = errorMessage(e)
    }
    const text = collectAssistantText(events)

    if (worktreePath) {
      if (errMsg === null) {
        try {
          const patch = await captureDeltaPatch(worktreePath)
          await applyPatchToParent(deps.cwd, patch, `agent(isolated): ${title}`)
        } catch (e) {
          logger.warn(`[subagent] worktree apply failed: ${errorMessage(e)}`)
        }
      }
      removeWorktree(deps.cwd, worktreePath)
    }

    const success = errMsg === null

    deps._subagentEventSink?.({
      _tag: 'subagent_end',
      childId,
      agentType: request.agentType,
      success,
      ...(success ? { output: text } : {}),
    })

    if (errMsg !== null) {
      return { _tag: 'error', error: errMsg, sessionId: childSession.id }
    }
    const data = yielded.length > 0 ? (yielded.length === 1 ? yielded[0] : yielded) : undefined
    return {
      _tag: 'success',
      output: text,
      sessionId: childSession.id,
      ...(data !== undefined ? { data } : {}),
    }
  }

  if (request.background) {
    const jobId = childSession.id
    await updateSessionLastRun(deps.db, childSession.id, {
      status: 'running',
      agentName: request.agentType,
      startedAt: Date.now(),
    }).catch(() => {})
    void runBody()
      .then(async (result) => {
        await updateSessionLastRun(deps.db, childSession.id, {
          status: 'completed',
          agentName: request.agentType,
          startedAt: Date.now(),
        }).catch(() => {})
        const success = result._tag === 'success'
        const synthetic = buildTaskNotification(
          childSession.id,
          success
            ? { ok: true, output: result.output }
            : { ok: false, error: (result as { error: string }).error },
        )
        const parentActive = deps.isSessionActive?.(parent.session.id) ?? true
        if (parentActive) {
          await appendMessage(deps.db, parent.session.id, {
            role: 'user',
            content: [{ _tag: 'text', text: synthetic }],
          }).catch((e) => {
            logger.warn(`[subagent] background 通知消息持久化失败: ${errorMessage(e)}`)
          })
        } else {
          await appendPendingSubagentNotice(deps.db, parent.session.id, synthetic).catch((e) => {
            logger.warn(`[subagent] background 通知入队失败: ${errorMessage(e)}`)
          })
        }
      })
      .catch((e) => {
        logger.warn(`[subagent] background 子 agent 执行失败: ${errorMessage(e)}`)
      })
    return { _tag: 'running', jobId, sessionId: childSession.id }
  }

  return runBody()
}
const DEFAULT_SUBAGENT_CONCURRENCY = 3
const MAX_SUBAGENT_CONCURRENCY = 10

export function normalizeSubagentConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) {
    return DEFAULT_SUBAGENT_CONCURRENCY
  }
  return Math.min(Math.trunc(value), MAX_SUBAGENT_CONCURRENCY)
}

type SubAgentRunner = (request: SubAgentRequest) => Promise<SubAgentResult>

export async function runSubAgents(
  deps: LoopDeps,
  parent: AgentState,
  requests: SubAgentRequest[],
  runOne: SubAgentRunner = (request) => runSubAgent(deps, parent, request),
): Promise<SubAgentResult[]> {
  if (requests.length === 0) return []
  const limit = normalizeSubagentConcurrency(deps.config.agents?.subagentConcurrency)
  const { results } = await mapWithConcurrencyLimit(
    requests,
    limit,
    async (request) => {
      try {
        return await runOne(request)
      } catch (e) {
        return { _tag: 'error' as const, error: errorMessage(e) }
      }
    },
    parent.abortController.signal,
  )
  return results.map(
    (result, i): SubAgentResult =>
      result ?? { _tag: 'error', error: `sub-agent task ${i + 1} was not started (run aborted)` },
  )
}
