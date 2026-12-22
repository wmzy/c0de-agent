import { resolveRoleModel } from '../core/model-roles.js'
import { chatStream, usageOfChunk, usageRecord } from '../llm/provider.js'
import { DEFAULT_MODEL_CAPABILITIES, type Registry, resolveRoute } from '../llm/registry.js'
import { fallbackChatOptions } from '../llm/routing.js'
import type { Config } from '../shared/types/config.js'
import type {
  ChatRequest,
  ChatTool,
  FinishReason,
  LlmUsageListener,
  ModelCapabilities,
} from '../shared/types/llm.js'

export type MemoryLlmConfig = Pick<
  Config,
  'providers' | 'fallback' | 'memory' | 'defaultProvider' | 'defaultModel' | 'roleRouting'
>

export function resolveModelOverride(
  raw: unknown,
): { provider: string; model: string } | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const candidate = raw as { provider?: unknown; model?: unknown }
  if (typeof candidate.provider !== 'string' || candidate.provider === '') return undefined
  if (typeof candidate.model !== 'string' || candidate.model === '') return undefined
  return { provider: candidate.provider, model: candidate.model }
}

export function resolveMemoryModel(config: MemoryLlmConfig): { provider: string; model: string } {
  return (
    resolveModelOverride(config.memory?.sharpshooter?.model) ?? resolveRoleModel(config, 'smol')
  )
}

export interface MemoryToolCall {
  name: string
  arguments: unknown
}

export interface MemoryToolCallResult {
  toolCalls: MemoryToolCall[]
  finishReason?: FinishReason
}

const SIDE_CALL_TIMEOUT_MS = 60_000

export async function callToolRequired(opts: {
  registry: Registry
  config: MemoryLlmConfig
  system: string
  input: string
  tool: ChatTool
  maxTokens: number
  signal?: AbortSignal
  model?: { provider: string; model: string }
  onUsage?: LlmUsageListener
  deadlineMs?: number
}): Promise<MemoryToolCallResult> {
  const { provider, model } = opts.model ?? resolveMemoryModel(opts.config)
  const deadlineMs = opts.deadlineMs ?? SIDE_CALL_TIMEOUT_MS
  const timeoutSignal = deadlineMs > 0 ? AbortSignal.timeout(deadlineMs) : undefined
  const signal =
    opts.signal && timeoutSignal
      ? AbortSignal.any([opts.signal, timeoutSignal])
      : (opts.signal ?? timeoutSignal)
  const request: ChatRequest = {
    model,
    system: opts.system,
    messages: [{ role: 'user', content: opts.input }],
    tools: [opts.tool],
    toolChoice: 'required',
    stream: true,
    maxTokens: opts.maxTokens,
  }
  const stream = chatStream({ registry: opts.registry, signal }, request, {
    provider,
    model,
    ...fallbackChatOptions(opts.config, provider, model, opts.registry),
  })
  const names = new Map<string, string>()
  const toolCalls: MemoryToolCall[] = []
  let finishReason: FinishReason | undefined
  let usage: ReturnType<typeof usageOfChunk>
  for await (const chunk of stream) {
    switch (chunk._tag) {
      case 'tool_call_start':
        names.set(chunk.id, chunk.name)
        break
      case 'tool_call_end': {
        const name = names.get(chunk.id)
        if (!name) break
        let args: unknown
        try {
          args = chunk.argumentsFinal !== undefined ? JSON.parse(chunk.argumentsFinal) : undefined
        } catch {
          args = undefined
        }
        toolCalls.push({ name, arguments: args })
        break
      }
      case 'done':
        finishReason = chunk.finishReason
        break
      case 'usage':
        usage = usageOfChunk(chunk)
        break
      case 'error':
        throw new Error(chunk.error.message)
      default:
        break
    }
  }
  if (usage && opts.onUsage) opts.onUsage(usageRecord(usage, { provider, model }))
  return { toolCalls, finishReason }
}

export type MemoryLlmCall = typeof callToolRequired

export function resolveModelCaps(
  registry: Registry,
  provider: string,
  model: string,
): ModelCapabilities {
  try {
    return resolveRoute(registry, provider, model).capabilities
  } catch {
    return DEFAULT_MODEL_CAPABILITIES
  }
}

export function routeAvailable(registry: Registry, provider: string, model: string): boolean {
  try {
    resolveRoute(registry, provider, model)
    return true
  } catch {
    return false
  }
}
