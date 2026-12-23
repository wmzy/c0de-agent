import { DEFAULT_PROTOCOL, hasProtocol } from '../llm/protocols/registry.js'
import {
  createRegistry,
  overrideToCapabilities,
  type Registry,
  rebuildRegistry,
  registerProvider,
  resolveRoute,
} from '../llm/registry.js'
import type { Config } from '../shared/types/config.js'
import type { ProviderConfig } from '../shared/types/llm.js'
import { envRefName, isEnvRef } from './config.js'
import { getLogger } from './logger.js'
import { decryptSecretSafe } from './secret.js'

const logger = getLogger('core.provider-registry')

function isValidProviderEntry(
  entry: unknown,
): entry is Record<string, unknown> & { baseURL: string } {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false
  const baseURL = (entry as Record<string, unknown>).baseURL
  return typeof baseURL === 'string' && baseURL.length > 0
}

function registerProviderFromConfig(registry: Registry, p: ProviderConfig): void {
  if (!isValidProviderEntry(p)) return
  const name = p.name || (p as { _tag?: string })._tag
  if (!name) return
  let apiKey: string | undefined
  if (isEnvRef(p.apiKey)) {
    const envName = envRefName(p.apiKey)
    const envValue = process.env[envName]
    if (envValue === undefined || envValue.length === 0) {
      logger.warn(
        `provider "${name}" 的 apiKey 引用环境变量 ${envName}，但该变量未设置，已跳过注册`,
      )
      return
    }
    apiKey = envValue
  } else {
    apiKey = typeof p.apiKey === 'string' && p.apiKey ? decryptSecretSafe(p.apiKey) : p.apiKey
    if (p.apiKey && apiKey === undefined) {
      logger.warn(
        `provider "${name}" 的 apiKey 无法在本机解密（配置来自其他机器或密文损坏），已跳过注册，请重新设置`,
      )
      return
    }
  }
  const rawProtocol =
    typeof p.protocol === 'string' && p.protocol.trim().length > 0
      ? p.protocol.trim()
      : DEFAULT_PROTOCOL
  if (!hasProtocol(rawProtocol)) {
    logger.warn(`provider "${name}" 使用未知协议 "${rawProtocol}"，已跳过注册`)
    return
  }
  const path = p.baseURL.replace(/\/+$/, '').endsWith('/v1') ? '/chat/completions' : undefined
  registerProvider(registry, {
    name,
    protocol: rawProtocol,
    baseURL: p.baseURL,
    apiKey: apiKey ?? p.apiKey ?? '',
    ...(path ? { path } : {}),
    ...(p.maxConcurrent !== undefined ? { maxConcurrent: p.maxConcurrent } : {}),
    ...(p.models
      ? { models: overrideToCapabilities(p.models, { providerId: name, baseURL: p.baseURL }) }
      : {}),
  })
}

function buildRegistryFromConfig(config: Config): Registry {
  const registry = createRegistry()
  for (const p of config.providers) {
    registerProviderFromConfig(registry, p)
  }
  return registry
}

function syncRegistryFromConfig(registry: Registry, config: Config): void {
  rebuildRegistry(registry, (next) => {
    for (const p of config.providers) {
      registerProviderFromConfig(next, p)
    }
  })
}

type RoutePreflight =
  | { ok: true }
  | {
      ok: false
      reason: 'no-providers' | 'provider-not-found'
      provider: string
      configured: string[]
    }
  | {
      ok: false
      reason: 'model-not-found'
      provider: string
      model: string
      knownModels: string[]
    }

function preflightRoute(
  registry: Registry,
  providers: ProviderConfig[],
  provider: string,
  model: string,
): RoutePreflight {
  const entries = providers.filter((p): p is ProviderConfig => p != null && typeof p === 'object')
  try {
    resolveRoute(registry, provider, model)
  } catch {
    if (entries.length === 0) {
      return { ok: false, reason: 'no-providers', provider, configured: [] }
    }
    return {
      ok: false,
      reason: 'provider-not-found',
      provider,
      configured: entries.map((p) => p.name).filter(Boolean),
    }
  }
  const providerDef = entries.find((p) => (p.name || (p as { _tag?: string })._tag) === provider)
  const modelNames = providerDef?.models ? Object.keys(providerDef.models) : undefined
  if (modelNames && modelNames.length > 0 && !modelNames.includes(model)) {
    return { ok: false, reason: 'model-not-found', provider, model, knownModels: modelNames }
  }
  return { ok: true }
}

export {
  buildRegistryFromConfig,
  isValidProviderEntry,
  preflightRoute,
  registerProviderFromConfig,
  syncRegistryFromConfig,
}
