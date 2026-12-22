import { randomUUID } from 'node:crypto'
import { clampTimerDelay } from '../shared/timer.js'
import type { AskAnswers, AskQuestion, AskResult } from '../shared/types/ask.js'

const DEFAULT_ASK_TIMEOUT_MS = 5 * 60 * 1000

type PendingAsk = {
  askId: string
  sessionId: string
  questions: AskQuestion[]
}

type AskRequestOptions = {
  sessionId: string
  questions: AskQuestion[]
  abort?: AbortSignal
  onRequired?: (pending: PendingAsk) => void
  onSettled?: (pending: PendingAsk) => void
}

type AskEntry = {
  pending: PendingAsk
  resolve: (result: AskResult) => void
  onRequired?: (pending: PendingAsk) => void
  onSettled?: (pending: PendingAsk) => void
  abort?: AbortSignal
  onAbort?: () => void
  timer?: ReturnType<typeof setTimeout>
}

type AskManagerOptions = {
  timeoutMs?: number
}

type AskManager = {
  request: (opts: AskRequestOptions) => Promise<AskResult>
  answer: (askId: string, answers: AskAnswers) => boolean
  pendingForSession: (sessionId: string) => PendingAsk | null
  has: (askId: string) => boolean
  size: () => number
  dispose: () => void
}

function createAskManager(opts: AskManagerOptions = {}): AskManager {
  const timeoutMs = clampTimerDelay(opts.timeoutMs, DEFAULT_ASK_TIMEOUT_MS, 1)
  const entries = new Map<string, AskEntry>()
  const activeBySession = new Map<string, AskEntry>()
  const queues = new Map<string, AskEntry[]>()
  let disposed = false

  const settle = (entry: AskEntry, result: AskResult): boolean => {
    const { askId, sessionId } = entry.pending
    if (!entries.has(askId)) return false
    entries.delete(askId)
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer)
      entry.timer = undefined
    }
    if (entry.abort && entry.onAbort) {
      entry.abort.removeEventListener('abort', entry.onAbort)
    }
    const wasActive = activeBySession.get(sessionId) === entry
    if (wasActive) activeBySession.delete(sessionId)
    entry.resolve(result)
    if (wasActive) entry.onSettled?.(entry.pending)
    if (wasActive && !disposed) activateNext(sessionId)
    return true
  }

  const activate = (entry: AskEntry): void => {
    activeBySession.set(entry.pending.sessionId, entry)
    entry.timer = setTimeout(() => {
      settle(entry, { _tag: 'cancelled', reason: 'timeout' })
    }, timeoutMs)
    entry.onRequired?.(entry.pending)
  }

  const activateNext = (sessionId: string): void => {
    const queue = queues.get(sessionId)
    while (queue && queue.length > 0) {
      const next = queue.shift()
      if (!next) break
      if (!entries.has(next.pending.askId)) continue
      if (next.abort?.aborted) {
        settle(next, { _tag: 'cancelled', reason: 'aborted' })
        continue
      }
      activate(next)
      return
    }
    if (queue && queue.length === 0) queues.delete(sessionId)
  }

  return {
    request(req) {
      const pending: PendingAsk = {
        askId: randomUUID(),
        sessionId: req.sessionId,
        questions: req.questions,
      }
      return new Promise<AskResult>((resolve) => {
        const entry: AskEntry = {
          pending,
          resolve,
          ...(req.onRequired ? { onRequired: req.onRequired } : {}),
          ...(req.onSettled ? { onSettled: req.onSettled } : {}),
          ...(req.abort ? { abort: req.abort } : {}),
        }
        entries.set(pending.askId, entry)
        if (req.abort) {
          entry.onAbort = () => {
            settle(entry, { _tag: 'cancelled', reason: 'aborted' })
          }
          if (req.abort.aborted) {
            settle(entry, { _tag: 'cancelled', reason: 'aborted' })
            return
          }
          req.abort.addEventListener('abort', entry.onAbort, { once: true })
        }
        if (!activeBySession.has(req.sessionId)) {
          activate(entry)
          return
        }
        const queue = queues.get(req.sessionId) ?? []
        queue.push(entry)
        queues.set(req.sessionId, queue)
      })
    },
    answer(askId, answers) {
      const entry = entries.get(askId)
      if (!entry) return false
      if (activeBySession.get(entry.pending.sessionId) !== entry) return false
      return settle(entry, { _tag: 'answered', answers })
    },
    pendingForSession(sessionId) {
      return activeBySession.get(sessionId)?.pending ?? null
    },
    has(askId) {
      return entries.has(askId)
    },
    size() {
      return entries.size
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const entry of [...entries.values()]) {
        settle(entry, { _tag: 'cancelled', reason: 'disposed' })
      }
      queues.clear()
    },
  }
}

export type { AskManager, AskManagerOptions, AskRequestOptions, PendingAsk }
export { createAskManager, DEFAULT_ASK_TIMEOUT_MS }
