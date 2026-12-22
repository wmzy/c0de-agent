import { createKanbanStore } from '../../kanban/index.js'
import { appendMessage } from '../../session/message.js'
import type { AgentEvent, AgentState } from '../../shared/types/agent.js'
import type { MessageContent } from '../../shared/types/message.js'
import type { ToolResult } from '../../shared/types/tool.js'
import type { LoopDeps } from '../loop.js'
import { inferToolMode, recordToolMetrics } from '../metrics.js'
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
