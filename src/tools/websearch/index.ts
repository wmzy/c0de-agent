import { decryptSecretSafe } from '../../core/secret.js'
import type { WebSearchConfig } from '../../shared/types/config.js'
import { headChars } from '../../shared/utils/string.js'
import { createFetch } from './fetch.js'
import { braveProvider } from './providers/brave.js'
import { duckduckgoProvider } from './providers/duckduckgo.js'
import { tavilyProvider } from './providers/tavily.js'
import type { Recency, WebSearchProvider, WebSearchProviderId, WebSearchResponse } from './types.js'
import { clampNumResults, DEFAULT_NUM_RESULTS } from './types.js'

const PROVIDERS: Record<WebSearchProviderId, WebSearchProvider> = {
  duckduckgo: duckduckgoProvider,
  tavily: tavilyProvider,
  brave: braveProvider,
}

function resolveKeys(config: WebSearchConfig): { tavily?: string; brave?: string } {
  const decrypt = (v?: string) => (v ? decryptSecretSafe(v) : v)
  return {
    tavily: process.env.TAVILY_API_KEY ?? decrypt(config.tavilyApiKey),
    brave: process.env.BRAVE_API_KEY ?? decrypt(config.braveApiKey),
  }
}

export function resolveProvider(
  preference: 'auto' | WebSearchProviderId,
  keys: { tavily?: string; brave?: string },
): WebSearchProvider {
  if (preference === 'auto') {
    if (tavilyProvider.isAvailable(keys.tavily)) return tavilyProvider
    if (braveProvider.isAvailable(keys.brave)) return braveProvider
    return duckduckgoProvider
  }
  const provider = PROVIDERS[preference]
  if (!provider) throw new Error(`Unknown websearch provider: ${preference}`)
  if (!provider.isAvailable(preference === 'tavily' ? keys.tavily : keys.brave)) {
    throw new Error(
      `${preference} provider requires an API key (set ${
        preference === 'tavily' ? 'TAVILY_API_KEY' : 'BRAVE_API_KEY'
      } or config).`,
    )
  }
  return provider
}

const SNIPPET_MAX = 240

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${headChars(text, Math.max(0, max - 1))}…`
}

export function formatForLLM(response: WebSearchResponse): string {
  const parts: string[] = []
  if (response.answer?.trim()) {
    parts.push(response.answer.trim())
  }
  if (response.sources.length > 0) {
    parts.push(`## Sources (${response.sources.length})`)
    for (const [i, src] of response.sources.entries()) {
      parts.push(`[${i + 1}] ${src.title}`)
      parts.push(`    ${src.url}`)
      if (src.snippet) parts.push(`    ${truncate(src.snippet, SNIPPET_MAX)}`)
    }
  }
  return parts.join('\n')
}

let fetchOverride: typeof fetch | undefined

export function setFetchOverride(f: typeof fetch | undefined): void {
  fetchOverride = f
}

function currentFetch(): typeof fetch {
  return fetchOverride ?? createFetch()
}

function isFallbackable(err: unknown): boolean {
  const status = (err as { status?: unknown })?.status
  return (
    typeof status !== 'number' ||
    status >= 500 ||
    status === 401 ||
    status === 403 ||
    status === 429
  )
}

export async function runWebSearch(
  input: { query: string; numResults?: number; recency?: Recency },
  config: WebSearchConfig,
  abort: AbortSignal,
): Promise<WebSearchResponse> {
  const keys = resolveKeys(config)
  const limit = clampNumResults(input.numResults)
  const apiKeyFor = (provider: WebSearchProvider) =>
    provider.id === 'tavily' ? keys.tavily : provider.id === 'brave' ? keys.brave : undefined
  const search = async (provider: WebSearchProvider): Promise<WebSearchResponse> => {
    const response = await provider.search({
      query: input.query,
      limit,
      recency: input.recency,
      signal: abort,
      apiKey: apiKeyFor(provider),
      fetchImpl: currentFetch(),
    })
    response.sources = response.sources.slice(0, limit)
    return response
  }

  if (config.provider === 'auto') {
    const chain = [tavilyProvider, braveProvider, duckduckgoProvider].filter((p) =>
      p.isAvailable(apiKeyFor(p)),
    )
    let lastError: unknown = null
    for (const provider of chain) {
      try {
        return await search(provider)
      } catch (err) {
        if (abort.aborted) throw err
        if (!isFallbackable(err)) throw err
        lastError = err
      }
    }
    if (lastError instanceof Error) throw lastError
    throw new Error(`websearch 无可用后端：${String(lastError)}`)
  }

  const provider = resolveProvider(config.provider, keys)
  return search(provider)
}

export { clampNumResults, DEFAULT_NUM_RESULTS }
