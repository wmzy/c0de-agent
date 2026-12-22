import type { ToolResult } from '../../shared/types/tool.js'

type LoopGuardVerdict =
  { action: 'none' } | { action: 'steer'; message: string } | { action: 'stop'; message: string }

type LoopGuardToolCall = { id: string; tool: string; input: unknown }

type LoopGuardToolResult = { id: string; result: ToolResult }

type LoopGuardOptions = { threshold?: number; stopAfter?: number }

type TrackedKey = { streak: number; steered: boolean; sinceSteer: number }

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalize(record[key])]),
    )
  }
  return value
}

function fingerprint(tool: string, input: unknown): string {
  let serialized: string
  try {
    serialized = JSON.stringify(canonicalize(input)) ?? 'null'
  } catch {
    serialized = String(input)
  }
  return `${tool}:${serialized}`
}

function isErrorResult(result: ToolResult | undefined): boolean {
  if (!result) return false
  return result._tag !== 'success' && result._tag !== 'truncated'
}

function createLoopGuard(opts: LoopGuardOptions = {}) {
  const threshold = opts.threshold ?? 5
  const stopAfter = opts.stopAfter ?? 2
  const tracked = new Map<string, TrackedKey>()

  const observe = (
    toolCalls: readonly LoopGuardToolCall[],
    results: readonly LoopGuardToolResult[],
  ): LoopGuardVerdict => {
    const resultById = new Map(results.map((r) => [r.id, r.result]))
    const failingKeys = new Set<string>()
    const failingTools = new Map<string, string>()
    for (const call of toolCalls) {
      const result = resultById.get(call.id)
      const key = fingerprint(call.tool, call.input)
      if (isErrorResult(result)) {
        failingKeys.add(key)
        failingTools.set(key, call.tool)
      } else if (result !== undefined) {
        tracked.delete(key)
      }
    }

    for (const key of Array.from(tracked.keys())) {
      if (!failingKeys.has(key)) tracked.delete(key)
    }

    let steerMessage: string | undefined
    let stopMessage: string | undefined
    for (const key of failingKeys) {
      const tool = failingTools.get(key) ?? 'tool'
      const entry = tracked.get(key) ?? { streak: 0, steered: false, sinceSteer: 0 }
      entry.streak += 1
      if (!entry.steered && entry.streak >= threshold) {
        entry.steered = true
        entry.sinceSteer = 0
        steerMessage = `Tool "${tool}" has failed ${entry.streak} times in a row with the same arguments. Stop retrying the identical call — change the approach, arguments, or tool, or report the blocker.`
      } else if (entry.steered) {
        entry.sinceSteer += 1
        if (entry.sinceSteer >= stopAfter) {
          stopMessage = `Loop guard stopped the run: tool "${tool}" kept failing after the steering warning (${entry.streak} consecutive identical error calls).`
        }
      }
      tracked.set(key, entry)
    }

    if (stopMessage) return { action: 'stop', message: stopMessage }
    if (steerMessage) return { action: 'steer', message: steerMessage }
    return { action: 'none' }
  }

  return { observe }
}

export type { LoopGuardOptions, LoopGuardToolCall, LoopGuardToolResult, LoopGuardVerdict }
export { canonicalize, createLoopGuard, fingerprint }
