import { usageEvents } from '../../db/schema.js'
import { saveLLMSegments, segmentFingerprint } from '../../session/segments.js'
import { generateId } from '../../shared/index.js'
import type { AgentState, LLMCall, LLMSegment, SegmentTrigger } from '../../shared/types/agent.js'
import type { ChatTool, FinishReason } from '../../shared/types/llm.js'
import { errorMessage } from '../../shared/utils/string.js'
import { getLogger } from '../logger.js'
import type { LoopDeps } from '../loop.js'
import type { StreamCollectResult } from './stream-collect.js'

const logger = getLogger('core.loop')

export function servedRoute(
  usage: StreamCollectResult['usage'],
  requested: { provider: string; model: string },
): { provider: string; model: string } {
  return { provider: usage?.provider ?? requested.provider, model: usage?.model ?? requested.model }
}

export async function manageSegment(
  state: AgentState,
  deps: LoopDeps,
  systemPrompt: string,
  tools: ChatTool[],
  requestStartTime: number,
  totalLatency: number,
  collectedUsage: StreamCollectResult['usage'],
  collectedText: string[],
  collectedThinking: string[],
  truncated: FinishReason | null,
  firstTokenTime: number | null,
  contextWindow: number | undefined,
  computedCost: number | null,
): Promise<void> {
  const fp = segmentFingerprint(systemPrompt, tools)
  const activeSeg = state.segments[state.segments.length - 1]
  const pendingTrigger = state.pendingSegmentTrigger
  let trigger: SegmentTrigger
  if (pendingTrigger) {
    trigger = pendingTrigger
    state.pendingSegmentTrigger = undefined
  } else if (!activeSeg) {
    trigger = 'initial'
  } else if (activeSeg.model !== state.config.model) {
    trigger = 'model_change'
  } else if (activeSeg.fingerprint !== fp) {
    trigger = activeSeg.systemPrompt !== systemPrompt ? 'system_prompt_change' : 'tools_change'
  } else {
    trigger = 'user_confirmed'
  }
  const needSegment =
    !!pendingTrigger ||
    !activeSeg ||
    activeSeg.model !== state.config.model ||
    activeSeg.fingerprint !== fp
  let currentSeg: LLMSegment
  if (!needSegment && activeSeg) {
    currentSeg = activeSeg
  } else {
    currentSeg = {
      id: generateId(),
      fingerprint: fp,
      provider: state.config.provider,
      model: state.config.model,
      systemPrompt,
      tools,
      startedAt: requestStartTime,
      trigger,
      agentName: state.config.agentName,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      calls: [],
    }
    state.segments.push(currentSeg)
  }

  const call: LLMCall = {
    id: generateId(),
    timestamp: requestStartTime,
    usage: {
      input: collectedUsage?.inputTokens ?? 0,
      output: collectedUsage?.outputTokens ?? 0,
      ...(collectedUsage?.cacheRead !== undefined ? { cacheRead: collectedUsage.cacheRead } : {}),
    },
    latency: {
      firstToken: firstTokenTime ? firstTokenTime - requestStartTime : totalLatency,
      total: totalLatency,
    },
    cost: computedCost,
    ...(collectedThinking.length > 0 ? { thinking: collectedThinking.join('') } : {}),
    responseText: collectedText.join(''),
    ...(truncated ? { finishReason: truncated } : {}),
  }
  currentSeg.calls.push(call)

  await saveLLMSegments(deps.db, state.session.id, state.segments)

  const served = servedRoute(collectedUsage, state.config)
  await deps.db.db
    .insert(usageEvents)
    .values({
      callId: call.id,
      sessionId: state.session.id,
      projectId: state.session.projectId ?? null,
      provider: served.provider,
      model: served.model,
      inputTokens: call.usage.input,
      outputTokens: call.usage.output,
      cacheRead: call.usage.cacheRead ?? 0,
      cost: computedCost,
      timestamp: call.timestamp,
    })
    .catch((err: unknown) => {
      logger.warn(`[loop] usage_events 写入失败（成本账本将缺失本次调用）：${errorMessage(err)}`)
    })
}
