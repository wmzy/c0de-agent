import { createKanbanStore } from '../../kanban/index.js'
import { appendMessage } from '../../session/message.js'
import type { AgentEvent, AgentState } from '../../shared/types/agent.js'
import type { MessageContent } from '../../shared/types/message.js'
import type { ToolResult } from '../../shared/types/tool.js'
import { searchRecall } from '../../tools/builtin/recall.js'
import type { LoopDeps } from '../loop.js'
import { inferToolMode, recordToolMetrics } from '../metrics.js'
import { injectSteering } from '../steering.js'
import type { CollectedToolCall } from '../tool-exec.js'
import { executeToolCalls } from '../tool-exec.js'
import { runSubAgent, runSubAgents } from './subagent.js'

function toolResultToContent(
  toolCallId: string,
  toolName: string,
  result: ToolResult,
): MessageContent[] {
  return [{ _tag: 'tool_result', id: toolCallId, tool: toolName, output: result }]
}

export async function* persistAssistantAndTools(
  state: AgentState,
  deps: LoopDeps,
  collectedText: string[],
  validCalls: CollectedToolCall[],
): AsyncGenerator<AgentEvent> {
  const subagentEvents: AgentEvent[] = []
  const eventSink = (ev: AgentEvent): void => {
    subagentEvents.push(ev)
  }

  const assistantContent: MessageContent[] = []
  if (collectedText.length > 0) {
    assistantContent.push({ _tag: 'text', text: collectedText.join('') })
  }
  for (const tc of validCalls) {
    assistantContent.push({
      _tag: 'tool_call',
      id: tc.id,
      tool: tc.tool,
      input: tc.input,
    })
  }
  if (assistantContent.length > 0) {
    const savedMsg = await appendMessage(deps.db, state.session.id, {
      role: 'assistant',
      content: assistantContent,
    })
    if (deps.hookRunner) {
      await deps.hookRunner.fireHooks('message:after', { message: savedMsg })
    }
  }

  for (const tc of validCalls) {
    yield { _tag: 'tool_call_start', id: tc.id, tool: tc.tool, input: tc.input }
  }

  if (validCalls.length > 0) {
    const toolExecStart = Date.now()
    const results = await executeToolCalls(
      deps.toolRegistry,
      deps.permission,
      {
        cwd: deps.cwd,
        session: { id: state.session.id, cwd: deps.cwd },
        abort: state.abortController.signal,
        ...(deps.urlRegistry ? { urlRegistry: deps.urlRegistry } : {}),
        ...(deps.steerAgent ? { steerAgent: deps.steerAgent } : {}),
        ...(deps.askUser ? { askUser: deps.askUser } : {}),
        ...(deps.bashJobs ? { bashJobs: deps.bashJobs } : {}),
        ...(deps.sessionMode ? { sessionMode: deps.sessionMode } : {}),
        ...(deps.approvePlan ? { approvePlan: deps.approvePlan } : {}),
        recall: (query: string, scope?: 'session' | 'project' | 'memory') =>
          searchRecall({
            db: deps.db,
            sessionId: state.session.id,
            projectId: state.session.projectId ?? null,
            cwd: deps.cwd,
            query,
            ...(scope ? { scope } : {}),
          }),
        loadToolSchemas: async (names: string[]) => {
          const resident = new Set(state.tools.filter((t) => !t.discoverable).map((t) => t.name))
          const hidden = new Set(state.tools.filter((t) => t.discoverable).map((t) => t.name))
          const loadedSet = new Set(state.loadedTools ?? [])
          const loaded: string[] = []
          const alreadyResident: string[] = []
          const unknown: string[] = []
          for (const raw of names) {
            const name = raw.trim()
            if (!name) continue
            if (resident.has(name)) alreadyResident.push(name)
            else if (hidden.has(name)) {
              if (!loadedSet.has(name)) loaded.push(name)
              loadedSet.add(name)
            } else unknown.push(name)
          }
          state.loadedTools = [...loadedSet].sort()
          if (loaded.length > 0) {
            await deps.persistLoadedTools?.(state.session.id, state.loadedTools)
          }
          return {
            loaded: [...new Set(loaded)],
            alreadyResident: [...new Set(alreadyResident)],
            unknown: [...new Set(unknown)],
          }
        },
        ...(deps.debugSpawn ? { debugSpawn: deps.debugSpawn } : {}),
        runSubAgent: (req) => runSubAgent({ ...deps, _subagentEventSink: eventSink }, state, req),
        runSubAgents: (reqs) =>
          runSubAgents({ ...deps, _subagentEventSink: eventSink }, state, reqs),
        ...(deps._subagentYieldCollector ? { collectYield: deps._subagentYieldCollector } : {}),
        todoState: {
          get: () => state.todoPhases,
          set: (phases) => {
            state.todoPhases = phases as typeof state.todoPhases
          },
        },
        ...(state.session.projectId
          ? { kanbanStore: createKanbanStore(deps.db, state.session.projectId) }
          : {}),
      },
      validCalls,
      deps.hookRunner,
    )
    const toolLatency = Date.now() - toolExecStart
    const metricsEnabled = deps.config.toolMetrics.enabled
    for (const { id, result } of results) {
      yield { _tag: 'tool_call_end', id, result }
      const tc = validCalls.find((c) => c.id === id)
      if (tc) {
        await appendMessage(deps.db, state.session.id, {
          role: 'tool',
          content: toolResultToContent(id, tc.tool, result),
        })
        if (tc.tool === 'propose_plan' && result._tag === 'success') {
          const plan = (tc.input as { plan?: unknown }).plan
          if (typeof plan === 'string' && plan.trim().length > 0) {
            injectSteering(
              state,
              `[Plan mode approved] 用户已批准以下计划，会话已切回普通模式。请立即按计划开始执行：\n${plan.trim()}`,
            )
          }
        }
        if (metricsEnabled) {
          const mode = inferToolMode(tc.tool, tc.input)
          const success = result._tag === 'success' || result._tag === 'truncated'
          void recordToolMetrics(
            deps.db,
            state.config.model,
            tc.tool,
            mode,
            success,
            toolLatency,
          ).catch(() => {})
        }
      }
    }
  }

  for (const ev of subagentEvents) {
    yield ev
  }
}
