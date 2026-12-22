import { messageTokens } from '../session/token.js'
import type { TokenBudget } from '../shared/types/agent.js'
import type { Message } from '../shared/types/message.js'
import type { CompactionConfig } from './config.js'

const SYSTEM_PROMPT_RATIO = 0.2
const HISTORY_RATIO = 0.6
const KEEP_RECENT_RATIO = 0.1

const CALIBRATION_ALPHA = 0.3
const CALIBRATION_MIN = 0.25
const CALIBRATION_MAX = 4

function createTokenBudget(
  totalTokens: number,
  opts?: { reserved?: number; historyBudget?: number; keepRecent?: number },
): TokenBudget {
  const reserved = opts?.reserved ?? Math.floor(totalTokens * SYSTEM_PROMPT_RATIO)
  return {
    total: totalTokens,
    reserved,
    available: totalTokens - reserved,
    historyBudget: opts?.historyBudget ?? Math.floor(totalTokens * HISTORY_RATIO),
    used: 0,
    keepRecent: opts?.keepRecent ?? Math.floor(totalTokens * KEEP_RECENT_RATIO),
  }
}

function estimateBudget(messages: Message[], factor = 1.0): number {
  const raw = messages.reduce((sum, m) => sum + messageTokens(m), 0)
  return factor === 1.0 ? raw : Math.round(raw * factor)
}

function fitToBudget(messages: Message[], budget: TokenBudget, factor = 1.0): Message[] {
  if (messages.length === 0) return []

  let recentTokens = 0
  let recentStart = messages.length
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m) continue
    const tc = messageTokens(m) * factor
    if (recentTokens + tc > budget.keepRecent) break
    recentTokens += tc
    recentStart = i
  }
  recentStart = Math.min(recentStart, messages.length - 1)

  const result: Message[] = []
  let used = 0
  const historyCap = budget.historyBudget
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (!m) continue
    const tc = messageTokens(m) * factor
    const mustKeep = i >= recentStart
    if (mustKeep || used + tc <= historyCap) {
      result.push(m)
      used += tc
    }
  }
  return result
}

function shouldCompact(
  _messages: Message[],
  budget: TokenBudget,
  config: CompactionConfig,
): boolean {
  if (!config.enabled) return false
  if (budget.available <= 0) return false
  const ratio = budget.used / budget.available
  return ratio >= config.threshold
}

function calibrateEstimate(prevFactor: number, estimated: number, actual: number): number {
  if (estimated <= 0 || actual <= 0) return prevFactor
  const observed = actual / estimated
  const clamped = Math.min(Math.max(observed, CALIBRATION_MIN), CALIBRATION_MAX)
  return prevFactor * (1 - CALIBRATION_ALPHA) + clamped * CALIBRATION_ALPHA
}

export { calibrateEstimate, createTokenBudget, estimateBudget, fitToBudget, shouldCompact }
