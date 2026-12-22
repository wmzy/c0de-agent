import type { StreamRuleChecker, StreamRuleMatch } from '../core/types.js'
import type { StreamRule } from './types.js'

export const STREAM_BUFFER_LIMIT = 65_536

export function renderStreamRuleInjection(rule: StreamRule): string {
  return `<stream-rule name="${rule.name}">\n${rule.body}\n</stream-rule>`
}

type RuleState = {
  rule: StreamRule
  lastHitStream: number | null
  triggered: boolean
  reportedThisStream: boolean
}

function gatePasses(state: RuleState, streamCount: number): boolean {
  if (state.rule.repeatMode === 'once') return !state.triggered
  if (state.rule.repeatMode === 'always') return true
  return state.lastHitStream === null || streamCount - state.lastHitStream >= state.rule.repeatGap
}

export function createStreamRuleChecker(rules: StreamRule[]): StreamRuleChecker {
  const states: RuleState[] = rules.map((rule) => ({
    rule,
    lastHitStream: null,
    triggered: false,
    reportedThisStream: false,
  }))
  let buffer = ''
  let streamCount = 0

  return {
    checkTextDelta(delta: string): StreamRuleMatch | null {
      if (states.length === 0 || delta.length === 0) return null
      buffer += delta
      if (buffer.length > STREAM_BUFFER_LIMIT)
        buffer = buffer.slice(buffer.length - STREAM_BUFFER_LIMIT)

      for (const state of states) {
        if (state.reportedThisStream) continue
        if (!state.rule.conditions.some((condition) => condition.test(buffer))) continue
        const passes = gatePasses(state, streamCount)
        state.lastHitStream = streamCount
        if (!passes) continue
        state.triggered = true
        state.reportedThisStream = true
        return { ruleName: state.rule.name, injection: renderStreamRuleInjection(state.rule) }
      }
      return null
    },

    resetStream(): void {
      buffer = ''
      streamCount += 1
      for (const state of states) state.reportedThisStream = false
    },
  }
}
