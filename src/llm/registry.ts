import type { ModelCapabilities, ModelOverride, ModelRole } from '../shared/types/llm.js'
import { type ProviderRef, resolveModelCatalogEntry } from './model-catalog.js'
import { DEFAULT_PROTOCOL, protocolFor } from './protocols/registry.js'
import type { ProtocolRoute } from './protocols/types.js'
import { llmError } from './schema/errors.js'
import type { Model } from './schema/options.js'
import { model as makeModel } from './schema/options.js'

type RouteEntry = ProtocolRoute & {
  models: Record<string, ModelCapabilities>
  maxConcurrent?: number
}

type RouteTable = {
  routes: Map<string, RouteEntry>
  roles: Map<string, { provider: string; model: string }>
}

type Registry = {
  table: RouteTable
}

const createRegistry = (): Registry => ({ table: { routes: new Map(), roles: new Map() } })

type ProviderInput = {
  name: string
  protocol?: string
  baseURL: string
  apiKey: string
  headers?: () => Record<string, string>
  path?: string
  models?: Record<string, ModelCapabilities>
  maxConcurrent?: number
}

const registerProvider = (registry: Registry, input: ProviderInput): void => {
  const protocol = protocolFor(input.protocol ?? DEFAULT_PROTOCOL)
  registry.table.routes.set(input.name, {
    ...protocol.createRoute({
      id: input.name,
      provider: input.name,
      baseURL: input.baseURL,
      apiKey: input.apiKey,
      headers: input.headers,
      path: input.path,
    }),
    models: input.models ?? {},
    ...(input.maxConcurrent !== undefined ? { maxConcurrent: input.maxConcurrent } : {}),
  })
}

type ResolveResult = {
  route: RouteEntry
  model: Model
  capabilities: ModelCapabilities
}

const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  contextWindow: 128_000,
  maxOutput: 8192,
  supportsTools: true,
  supportsVision: false,
  supportsThinking: false,
  costPer1kInput: 0,
  costPer1kOutput: 0,
}

function overrideToCapabilities(
  overrides: Record<string, ModelOverride>,
  route: ProviderRef = {},
): Record<string, ModelCapabilities> {
  const result: Record<string, ModelCapabilities> = {}
  for (const [name, o] of Object.entries(overrides)) {
    const catalog = catalogCapabilities(route, name)
    result[name] = {
      contextWindow: o.contextWindow ?? catalog.contextWindow,
      maxOutput: o.maxOutput ?? catalog.maxOutput,
      supportsTools: o.supportsTools ?? catalog.supportsTools,
      supportsVision: o.supportsVision ?? catalog.supportsVision,
      supportsThinking: o.supportsThinking ?? catalog.supportsThinking,
      costPer1kInput: o.costPer1kInput ?? DEFAULT_MODEL_CAPABILITIES.costPer1kInput,
      costPer1kOutput: o.costPer1kOutput ?? DEFAULT_MODEL_CAPABILITIES.costPer1kOutput,
      ...(o.cacheReadCostPer1kInput !== undefined
        ? { cacheReadCostPer1kInput: o.cacheReadCostPer1kInput }
        : {}),
      ...(o.cacheWriteCostPer1kInput !== undefined
        ? { cacheWriteCostPer1kInput: o.cacheWriteCostPer1kInput }
        : {}),
    }
  }
  return result
}

const resolveRoute = (registry: Registry, provider: string, modelId: string): ResolveResult => {
  const route = registry.table.routes.get(provider)
  if (route === undefined) {
    throw llmError('LLM', 'resolve', {
      _tag: 'NoRoute',
      route: `${provider}`,
      provider,
      model: modelId,
    })
  }
  const capabilities =
    route.models[modelId] ??
    catalogCapabilities({ providerId: provider, baseURL: route.baseURL }, modelId)
  return {
    route,
    model: makeModel(modelId, provider, {
      context: capabilities.contextWindow,
      output: capabilities.maxOutput,
    }),
    capabilities,
  }
}

function catalogCapabilities(route: ProviderRef, modelId: string): ModelCapabilities {
  const capabilities: ModelCapabilities = { ...DEFAULT_MODEL_CAPABILITIES }
  try {
    const entry = resolveModelCatalogEntry(route, modelId)
    if (entry === null) return capabilities
    if (typeof entry.contextWindow === 'number' && entry.contextWindow > 0) {
      capabilities.contextWindow = entry.contextWindow
    }
    if (typeof entry.maxOutput === 'number' && entry.maxOutput > 0) {
      capabilities.maxOutput = entry.maxOutput
    }
    if (typeof entry.supportsTools === 'boolean') {
      capabilities.supportsTools = entry.supportsTools
    }
    if (typeof entry.supportsVision === 'boolean') {
      capabilities.supportsVision = entry.supportsVision
    }
    if (typeof entry.supportsThinking === 'boolean') {
      capabilities.supportsThinking = entry.supportsThinking
    }
  } catch {}
  return capabilities
}

const resolveModelByRole = (
  registry: Registry,
  role: ModelRole,
): { provider: string; model: string } => {
  const key = role._tag
  const entry = registry.table.roles.get(key)
  if (entry === undefined) {
    const fallback = registry.table.roles.get('default')
    if (fallback === undefined) {
      throw llmError('LLM', 'resolve', {
        _tag: 'NoRoute',
        route: `role:${key}`,
        provider: 'unknown',
        model: 'unknown',
      })
    }
    return fallback
  }
  return entry
}

const setRole = (registry: Registry, role: ModelRole, provider: string, model: string): void => {
  registry.table.roles.set(role._tag, { provider, model })
}

const rebuildRegistry = (registry: Registry, builder: (next: Registry) => void): void => {
  const next = createRegistry()
  builder(next)
  registry.table = next.table
}

export type { ProviderInput, Registry, ResolveResult, RouteEntry, RouteTable }
export {
  createRegistry,
  DEFAULT_MODEL_CAPABILITIES,
  overrideToCapabilities,
  rebuildRegistry,
  registerProvider,
  resolveModelByRole,
  resolveRoute,
  setRole,
}
