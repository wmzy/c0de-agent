type WebSearchProviderId = 'duckduckgo' | 'tavily' | 'brave'

type Recency = 'day' | 'week' | 'month' | 'year'

type WebSearchSource = {
  title: string
  url: string
  snippet?: string
}

type WebSearchParams = {
  query: string
  limit?: number
  recency?: Recency
  signal?: AbortSignal
  apiKey?: string
  fetchImpl?: typeof fetch
}

type WebSearchResponse = {
  provider: WebSearchProviderId
  answer?: string
  sources: WebSearchSource[]
}

type WebSearchProvider = {
  id: WebSearchProviderId
  isAvailable: (apiKey?: string) => boolean
  search: (params: WebSearchParams) => Promise<WebSearchResponse>
}

const DEFAULT_NUM_RESULTS = 8
const MAX_NUM_RESULTS = 20
const MIN_NUM_RESULTS = 1

function clampNumResults(n: number | undefined, fallback: number = DEFAULT_NUM_RESULTS): number {
  if (n === undefined || Number.isNaN(n)) return fallback
  return Math.min(MAX_NUM_RESULTS, Math.max(MIN_NUM_RESULTS, Math.trunc(n)))
}

function httpStatusError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number }
  err.status = status
  return err
}

async function assertOk(
  response: Response,
  label: string,
  extractMessage?: (raw: string) => string,
): Promise<void> {
  if (response.ok) return
  const raw = await response.text().catch(() => response.statusText)
  const msg = extractMessage ? extractMessage(raw) : raw
  throw httpStatusError(`${label} API error (${response.status}): ${msg}`, response.status)
}

export type {
  Recency,
  WebSearchParams,
  WebSearchProvider,
  WebSearchProviderId,
  WebSearchResponse,
  WebSearchSource,
}
export {
  assertOk,
  clampNumResults,
  DEFAULT_NUM_RESULTS,
  httpStatusError,
  MAX_NUM_RESULTS,
  MIN_NUM_RESULTS,
}
