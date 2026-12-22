import type { Registry } from './registry.js'
import { resolveRoute } from './registry.js'
import { withRetry } from './retry.js'
import { isLLMError } from './schema/errors.js'

type FallbackChain = {
  primary: { provider: string; model: string }
  fallbacks: { provider: string; model: string }[]
  maxRetries: number
  retryDelay: number
  sleep?: (ms: number) => Promise<void>
}

type RunFn<T> = (provider: string, model: string) => Promise<T>

function chainTargets(chain: FallbackChain): { provider: string; model: string }[] {
  return [chain.primary, ...chain.fallbacks]
}

type RouteGuard = { kind: 'serve' } | { kind: 'skip'; error: unknown }

function guardRouteTarget(
  registry: Registry,
  target: { provider: string; model: string },
  isPrimary: boolean,
): RouteGuard {
  try {
    resolveRoute(registry, target.provider, target.model)
    return { kind: 'serve' }
  } catch (error) {
    if (isPrimary) throw error
    return { kind: 'skip', error }
  }
}

const runWithFallback = async <T>(
  registry: Registry,
  chain: FallbackChain,
  run: RunFn<T>,
): Promise<{ result: T; provider: string; model: string }> => {
  const targets = chainTargets(chain)
  let lastError: unknown

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]
    if (target === undefined) continue
    const guard = guardRouteTarget(registry, target, i === 0)
    if (guard.kind === 'skip') {
      lastError = guard.error
      continue
    }
    try {
      const result = await withRetry(() => run(target.provider, target.model), {
        maxRetries: chain.maxRetries,
        sleep: chain.sleep,
        initialDelayMs: chain.retryDelay,
      })
      return { result, provider: target.provider, model: target.model }
    } catch (error) {
      lastError = error
      if (!shouldFallOver(error)) throw error
    }
  }
  throw lastError
}

const shouldFallOver = (error: unknown): boolean => {
  if (!isLLMError(error)) return false
  const reason = error.reason
  if (reason._tag === 'ProviderInternal') return true
  if (reason._tag === 'RateLimit') return true
  if (reason._tag === 'Authentication') return true
  if (reason._tag === 'QuotaExceeded') return true
  return false
}

type FallbackChainEntry = { provider: string; model: string }

type FallbackSourceProvider = {
  name?: string
  _tag?: string
  models?: Record<string, unknown>
}

type FallbackSourceConfig = {
  providers: FallbackSourceProvider[]
  fallback: {
    enabled: boolean
    maxRetries: number
    retryDelay: number
    chains?: Record<string, FallbackChainEntry[]>
  }
}

function explicitChainEntries(
  config: FallbackSourceConfig,
  provider: string,
  model: string,
  registry: Registry | undefined,
): FallbackChainEntry[] {
  const raw = config.fallback.chains?.[`${provider}/${model}`]
  if (!Array.isArray(raw)) return []
  const out: FallbackChainEntry[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const candidate = entry as { provider?: unknown; model?: unknown }
    if (typeof candidate.provider !== 'string' || typeof candidate.model !== 'string') continue
    if (candidate.provider.length === 0 || candidate.model.length === 0) continue
    if (candidate.provider === provider && candidate.model === model) continue
    if (registry !== undefined) {
      try {
        resolveRoute(registry, candidate.provider, candidate.model)
      } catch {
        continue
      }
    }
    out.push({ provider: candidate.provider, model: candidate.model })
  }
  return out
}

function buildFallbackChain(
  config: FallbackSourceConfig,
  provider: string,
  model: string,
  registry?: Registry,
): FallbackChain | undefined {
  const fb = config.fallback
  if (!fb.enabled) return undefined
  const seen = new Set<string>([`${provider}/${model}`])
  const fallbacks: FallbackChainEntry[] = []
  const add = (entry: FallbackChainEntry): void => {
    const key = `${entry.provider}/${entry.model}`
    if (seen.has(key)) return
    seen.add(key)
    fallbacks.push(entry)
  }
  for (const entry of explicitChainEntries(config, provider, model, registry)) add(entry)
  for (const p of config.providers) {
    const name = p.name || p._tag
    if (!name || name === provider) continue
    if (p.models === undefined || !(model in p.models)) continue
    add({ provider: name, model })
  }
  return {
    primary: { provider, model },
    fallbacks,
    maxRetries: fb.maxRetries,
    retryDelay: fb.retryDelay,
  }
}

function fallbackChatOptions(
  config: FallbackSourceConfig,
  provider: string,
  model: string,
  registry?: Registry,
): { fallback?: FallbackChain } {
  const fallback = buildFallbackChain(config, provider, model, registry)
  return fallback ? { fallback } : {}
}

export type { FallbackChain, FallbackChainEntry, RouteGuard }
export {
  buildFallbackChain,
  chainTargets,
  fallbackChatOptions,
  guardRouteTarget,
  runWithFallback,
  shouldFallOver,
}
