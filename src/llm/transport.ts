import { sseDataPayloads } from '../shared/utils/sse.js'
import { errorMessage } from '../shared/utils/string.js'
import { isContextOverflow } from './provider-error.js'
import { parseRetryAfterHeaders } from './retry.js'
import { llmError } from './schema/errors.js'

const STREAM_FIRST_EVENT_TIMEOUT_MS = 60_000
const STREAM_IDLE_TIMEOUT_MS = 120_000

const sseFraming = async function* (
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string, void, unknown> {
  for await (const data of sseDataPayloads(stream, signal)) {
    if (data !== '[DONE]') yield data
  }
}

type StreamHTTPOptions = {
  url: string
  body: unknown
  headers: Record<string, string>
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

const httpPost = async (options: StreamHTTPOptions): Promise<ReadableStream<Uint8Array>> => {
  const fetchImpl = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await fetchImpl(options.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...options.headers },
      body: JSON.stringify(options.body),
      signal: options.signal,
    })
  } catch (cause) {
    throw llmError('ProviderShared', 'request', {
      _tag: 'Transport',
      message: `Failed to send request to ${options.url}: ${errorMessage(cause)}`,
      kind: 'network',
      url: options.url,
    })
  }
  if (!response.ok || response.body === null) {
    const text = await response.text().catch(() => '')
    throw classifyHttpError(response.status, text, options.url, response.headers)
  }
  return response.body
}

const classifyHttpError = (
  status: number,
  body: string,
  url: string,
  headers: Headers,
): ReturnType<typeof llmError> => {
  const http = {
    request: { method: 'POST', url, headers: {} },
    response: { status, headers: Object.fromEntries(headers.entries()) },
    body,
  }
  if (status === 401 || status === 403) {
    return llmError('ProviderShared', 'request', {
      _tag: 'Authentication',
      message: body || `Authentication failed (${status})`,
      kind: status === 401 ? 'invalid' : 'insufficient-permissions',
      http,
    })
  }
  if (status === 429) {
    const retryAfterMs = parseRetryAfterHeaders(
      headers.get('retry-after-ms'),
      headers.get('retry-after'),
    )
    return llmError('ProviderShared', 'request', {
      _tag: 'RateLimit',
      message: body || 'Rate limited',
      retryAfterMs,
      http,
    })
  }
  if (status === 402 || /quota|billing|insufficient.{0,4}quota|exceeded.{0,12}limit/i.test(body)) {
    return llmError('ProviderShared', 'request', {
      _tag: 'QuotaExceeded',
      message: body || `Quota exceeded (${status})`,
      http,
    })
  }
  if (status >= 500) {
    return llmError('ProviderShared', 'request', {
      _tag: 'ProviderInternal',
      message: body || `Provider error (${status})`,
      status,
      http,
    })
  }
  if (status === 413 || (status === 400 && body.length === 0) || isContextOverflow(body)) {
    return llmError('ProviderShared', 'request', {
      _tag: 'InvalidRequest',
      message: body || 'Context overflow',
      classification: 'context-overflow',
      http,
    })
  }
  if (/content.{0,4}(filter|policy)|safety/i.test(body)) {
    return llmError('ProviderShared', 'request', {
      _tag: 'ContentPolicy',
      message: body || 'Content policy violation',
      http,
    })
  }
  return llmError('ProviderShared', 'request', {
    _tag: 'UnknownProvider',
    message: body || `Unknown provider error (${status})`,
    status,
    http,
  })
}

export type { StreamHTTPOptions }
export {
  classifyHttpError,
  httpPost,
  STREAM_FIRST_EVENT_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  sseFraming,
}
