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
  return false
}

type FallbackSourceProvider = {
  name?: string
  _tag?: string
  models?: Record<string, unknown>
}

type FallbackSourceConfig = {
  providers: FallbackSourceProvider[]
  fallback: { enabled: boolean; maxRetries: number; retryDelay: number }
}

function buildFallbackChain(
  config: FallbackSourceConfig,
  provider: string,
  model: string,
): FallbackChain | undefined {
  const fb = config.fallback
  if (!fb.enabled) return undefined
  const fallbacks = config.providers
    .filter((p) => {
      const name = p.name || p._tag
      if (!name || name === provider) return false
      return p.models !== undefined && model in p.models
    })
    .map((p) => ({ provider: (p.name || p._tag) as string, model }))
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
): { fallback?: FallbackChain } {
  const fallback = buildFallbackChain(config, provider, model)
  return fallback ? { fallback } : {}
}

export type { FallbackChain, RouteGuard }
export {
  buildFallbackChain,
  chainTargets,
  fallbackChatOptions,
  guardRouteTarget,
  runWithFallback,
  shouldFallOver,
}
