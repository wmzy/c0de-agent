import { errorMessage } from '../../shared/utils/string.js'

type HttpContext = {
  request: { method: string; url: string; headers: Record<string, string> }
  response?: { status: number; headers: Record<string, string> }
  body?: string
  requestId?: string
}

type LLMErrorReason =
  | {
      _tag: 'InvalidRequest'
      message: string
      parameter?: string
      classification?: 'context-overflow'
      http?: HttpContext
    }
  | { _tag: 'NoRoute'; route: string; provider: string; model: string }
  | {
      _tag: 'Authentication'
      message: string
      kind: 'missing' | 'invalid' | 'expired' | 'insufficient-permissions' | 'unknown'
      http?: HttpContext
    }
  | {
      _tag: 'RateLimit'
      message: string
      retryAfterMs?: number
      http?: HttpContext
    }
  | { _tag: 'QuotaExceeded'; message: string; http?: HttpContext }
  | { _tag: 'ContentPolicy'; message: string; http?: HttpContext }
  | {
      _tag: 'ProviderInternal'
      message: string
      status: number
      retryAfterMs?: number
      http?: HttpContext
    }
  | { _tag: 'Transport'; message: string; kind?: string; url?: string; http?: HttpContext }
  | { _tag: 'InvalidProviderOutput'; message: string; raw?: string }
  | { _tag: 'UnknownProvider'; message: string; status?: number; http?: HttpContext }

const reasonMessage = (reason: LLMErrorReason): string => {
  switch (reason._tag) {
    case 'NoRoute':
      return `No LLM route for model "${reason.model}" using provider "${reason.provider}" (route "${reason.route}")`
    default:
      return reason.message
  }
}

function parseErrorMarker(e: unknown, raw: string): { _parseError: string; _raw: string } {
  return {
    _parseError: isLLMError(e) ? reasonMessage(e.reason) : errorMessage(e),
    _raw: raw,
  }
}

type RetryPolicy = {
  maxRetries: number
  maxDelay: number
}

const TRANSPORT_MAX_RETRIES = 2
const TRANSPORT_MAX_DELAY = 5_000

const RETRYABLE_TRANSPORT_KINDS = new Set(['network', 'timeout'])

const retryPolicy = (reason: LLMErrorReason): RetryPolicy | undefined => {
  switch (reason._tag) {
    case 'RateLimit':
    case 'ProviderInternal':
      return { maxRetries: Number.POSITIVE_INFINITY, maxDelay: Number.POSITIVE_INFINITY }
    case 'Transport':
      if (reason.kind !== undefined && RETRYABLE_TRANSPORT_KINDS.has(reason.kind)) {
        return { maxRetries: TRANSPORT_MAX_RETRIES, maxDelay: TRANSPORT_MAX_DELAY }
      }
      return undefined
    default:
      return undefined
  }
}

const reasonRetryable = (reason: LLMErrorReason): boolean => retryPolicy(reason) !== undefined

const reasonRetryAfterMs = (reason: LLMErrorReason): number | undefined => {
  if (reason._tag === 'RateLimit' || reason._tag === 'ProviderInternal') {
    return reason.retryAfterMs
  }
  return undefined
}

type LLMError = {
  _tag: 'LLMError'
  module: string
  method: string
  reason: LLMErrorReason
  message: string
}

const llmError = (module: string, method: string, reason: LLMErrorReason): LLMError => ({
  _tag: 'LLMError',
  module,
  method,
  reason,
  message: `${module}.${method}: ${reasonMessage(reason)}`,
})

const isLLMError = (e: unknown): e is LLMError =>
  typeof e === 'object' && e !== null && (e as { _tag?: string })._tag === 'LLMError'

type ToolFailure = {
  _tag: 'ToolFailure'
  message: string
  metadata?: Record<string, unknown>
}

const toolFailure = (message: string, metadata?: Record<string, unknown>): ToolFailure => ({
  _tag: 'ToolFailure',
  message,
  metadata,
})

const isToolFailure = (e: unknown): e is ToolFailure =>
  typeof e === 'object' && e !== null && (e as { _tag?: string })._tag === 'ToolFailure'

export type { HttpContext, LLMError, LLMErrorReason, RetryPolicy, ToolFailure }
export {
  isLLMError,
  isToolFailure,
  llmError,
  parseErrorMarker,
  reasonMessage,
  reasonRetryAfterMs,
  reasonRetryable,
  retryPolicy,
  toolFailure,
}
