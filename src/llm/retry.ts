import { MAX_TIMER_MS, sleep } from '../shared/timer.js'
import type { LLMErrorReason, RetryPolicy } from './schema/errors.js'
import { isLLMError, reasonRetryAfterMs, retryPolicy } from './schema/errors.js'

const RETRY_INITIAL_DELAY = 2_000
const RETRY_BACKOFF_FACTOR = 2
const RETRY_MAX_DELAY_NO_HEADERS = 30_000
const RETRY_MAX_DELAY = MAX_TIMER_MS

const errorHeaders = (error: unknown): Record<string, string> | undefined => {
  if (!isLLMError(error)) return undefined
  const reason = error.reason
  if ('http' in reason && reason.http?.response) {
    return reason.http.response.headers
  }
  return undefined
}

const capDelay = (ms: number): number => Math.min(ms, RETRY_MAX_DELAY)

const parsePositiveFinite = (s: string): number | null => {
  const n = Number.parseFloat(s)
  return Number.isFinite(n) && n > 0 ? n : null
}

const parseRetryAfterHeaders = (
  retryAfterMs?: string | null,
  retryAfter?: string | null,
): number | undefined => {
  if (retryAfterMs !== null && retryAfterMs !== undefined) {
    const parsedMs = parsePositiveFinite(retryAfterMs)
    if (parsedMs !== null) return Math.ceil(parsedMs)
  }
  if (retryAfter !== null && retryAfter !== undefined) {
    const parsedSeconds = parsePositiveFinite(retryAfter)
    if (parsedSeconds !== null) return Math.ceil(parsedSeconds * 1000)
    const parsed = Date.parse(retryAfter) - Date.now()
    if (!Number.isNaN(parsed) && parsed > 0) return Math.ceil(parsed)
  }
  return undefined
}

const delay = (
  attempt: number,
  error?: unknown,
  initialDelayMs = RETRY_INITIAL_DELAY,
  random: () => number = Math.random,
): number => {
  const headers = errorHeaders(error)
  const backoff = (): number => {
    const base = capDelay(
      Math.min(initialDelayMs * RETRY_BACKOFF_FACTOR ** (attempt - 1), RETRY_MAX_DELAY_NO_HEADERS),
    )
    return Math.round(base * (0.75 + random() * 0.25))
  }
  if (headers) {
    const parsed = parseRetryAfterHeaders(headers['retry-after-ms'], headers['retry-after'])
    if (parsed !== undefined) return capDelay(parsed)
  }
  return backoff()
}

type Retryable = {
  message: string
  reason: LLMErrorReason
  policy: RetryPolicy
}

const retryable = (error: unknown): Retryable | undefined => {
  if (!isLLMError(error)) return undefined
  const reason = error.reason
  const policy = retryPolicy(reason)
  if (!policy) return undefined
  return { message: error.message, reason, policy }
}

type RetryOptions = {
  maxRetries: number
  sleep?: (ms: number) => Promise<void>
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void
  initialDelayMs?: number
  random?: () => number
}

const defaultSleep = sleep

const withRetry = async <T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> => {
  const sleep = options.sleep ?? defaultSleep
  let attempt = 0
  for (;;) {
    try {
      return await fn()
    } catch (error) {
      const canRetry = retryable(error)
      if (!canRetry || attempt >= Math.min(options.maxRetries, canRetry.policy.maxRetries))
        throw error
      attempt += 1
      const fallbackReason: LLMErrorReason = isLLMError(error)
        ? error.reason
        : { _tag: 'InvalidRequest', message: '' }
      const delayMs = Math.min(
        reasonRetryAfterMs(fallbackReason) ??
          delay(attempt, error, options.initialDelayMs, options.random),
        canRetry.policy.maxDelay,
      )
      options.onRetry?.({ attempt, delayMs, error })
      await sleep(delayMs)
    }
  }
}

export type { Retryable, RetryOptions }
export {
  delay,
  parseRetryAfterHeaders,
  RETRY_INITIAL_DELAY,
  RETRY_MAX_DELAY,
  RETRY_MAX_DELAY_NO_HEADERS,
  retryable,
  withRetry,
}
