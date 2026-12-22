import type { LLMSegment } from './types/agent.js'
import type { SessionUsage } from './types/session-view.js'

export function aggregateSegmentUsage(segments: LLMSegment[]): SessionUsage {
  const calls = segments.flatMap((s) => s.calls ?? [])
  let inputTokens = 0
  let outputTokens = 0
  let cacheRead = 0
  let cost = 0
  let unknownCostCalls = 0
  for (const c of calls) {
    inputTokens += c.usage.input
    outputTokens += c.usage.output
    cacheRead += c.usage.cacheRead ?? 0
    if (c.cost == null) {
      unknownCostCalls += 1
    } else {
      cost += c.cost
    }
  }
  return { inputTokens, outputTokens, cacheRead, cost, unknownCostCalls, calls: calls.length }
}
