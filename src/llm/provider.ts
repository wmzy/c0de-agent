import type {
  ContentPart as ChatContentPart,
  ChatMessage,
  ChatRequest,
  ChatTool,
  LlmCallUsage,
  LlmUsageListener,
  StreamChunk,
} from '../shared/types/llm.js'
import { protocolFor } from './protocols/registry.js'
import type { Registry } from './registry.js'
import { resolveRoute } from './registry.js'
import { withRetry } from './retry.js'
import type { FallbackChain } from './routing.js'
import { chainTargets, guardRouteTarget, shouldFallOver } from './routing.js'
import { llmError } from './schema/errors.js'
import type { StreamEvent } from './schema/events.js'
import type { ContentPart, InternalRequest, Message, ToolDefinition } from './schema/messages.js'
import { model as makeModel } from './schema/options.js'
import {
  httpPost,
  STREAM_FIRST_EVENT_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
  sseFraming,
} from './transport.js'

type ProviderContext = {
  registry: Registry
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  streamTimeouts?: { firstEventMs?: number; idleMs?: number }
}

const safeParseArgs = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

const toInternalMessage = (msg: ChatMessage): Message => {
  if (msg.role === 'tool' && msg.toolCallId !== undefined) {
    const parts = typeof msg.content === 'string' ? [] : (msg.content as ChatContentPart[])
    const text =
      typeof msg.content === 'string'
        ? msg.content
        : parts.map((p) => (p.type === 'text' ? p.text : '')).join('')
    const content: ContentPart[] = [
      {
        type: 'tool-result',
        id: msg.toolCallId,
        name: 'tool',
        result: { type: 'text', value: text },
      },
    ]
    for (const part of parts) {
      if (part.type === 'image') {
        content.push({ type: 'image', mediaType: part.mediaType, data: part.data })
      }
    }
    return { role: 'tool', content }
  }
  if (typeof msg.content === 'string') {
    return { role: msg.role, content: [{ type: 'text', text: msg.content }] }
  }
  const parts: ContentPart[] = (msg.content as ChatContentPart[]).map((p) => {
    if (p.type === 'text') return { type: 'text' as const, text: p.text }
    return { type: 'image' as const, mediaType: p.mediaType, data: p.data }
  })
  if (msg.role === 'assistant' && msg.toolCalls !== undefined) {
    const toolParts: ContentPart[] = msg.toolCalls.map((tc) => ({
      type: 'tool-call',
      id: tc.id,
      name: tc.name,
      input: safeParseArgs(tc.arguments),
    }))
    return { role: 'assistant', content: [...parts, ...toolParts] }
  }
  return { role: msg.role, content: parts }
}

const toInternalTool = (tool: ChatTool): ToolDefinition => ({
  name: tool.name,
  description: tool.description,
  inputSchema: tool.parameters,
})

const toStreamChunk = (event: StreamEvent): StreamChunk | null => {
  switch (event.type) {
    case 'text-delta':
      return { _tag: 'text', text: event.text }
    case 'tool-input-start':
      return { _tag: 'tool_call_start', id: event.id, name: event.name }
    case 'tool-input-delta':
      return { _tag: 'tool_call_delta', id: event.id, argumentsDelta: event.text }
    case 'tool-input-end':
      return null
    case 'tool-call':
      return { _tag: 'tool_call_end', id: event.id, argumentsFinal: JSON.stringify(event.input) }
    case 'reasoning-delta':
      return { _tag: 'thinking', text: event.text }
    case 'step-finish':
      if (event.usage !== undefined) {
        return {
          _tag: 'usage',
          inputTokens: event.usage.inputTokens ?? 0,
          outputTokens: event.usage.outputTokens ?? 0,
          cacheRead: event.usage.cacheReadInputTokens,
        }
      }
      return null
    case 'finish':
      return { _tag: 'done', finishReason: event.reason }
    case 'provider-error':
      return {
        _tag: 'error',
        error: {
          message: event.message,
          retryable: event.retryable ?? false,
          ...(event.classification !== undefined ? { classification: event.classification } : {}),
        },
      }
    default:
      return null
  }
}

type ChatOptions = {
  provider: string
  model: string
  fallback?: FallbackChain
  sleep?: (ms: number) => Promise<void>
}

const buildInternalRequest = (
  request: ChatRequest,
  provider: string,
  modelId: string,
): InternalRequest => ({
  model: makeModel(modelId, provider),
  system: request.system !== undefined ? [{ type: 'text', text: request.system }] : [],
  messages: request.messages.map(toInternalMessage),
  tools: (request.tools ?? []).map(toInternalTool),
  generation: {
    ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.promptCacheKey !== undefined ? { promptCacheKey: request.promptCacheKey } : {}),
    ...(request.reasoningEffort !== undefined ? { reasoningEffort: request.reasoningEffort } : {}),
    ...(request.reasoningParam !== undefined ? { reasoningParam: request.reasoningParam } : {}),
  },
  toolChoice:
    request.tools !== undefined && request.tools.length > 0
      ? { type: request.toolChoice ?? 'auto' }
      : undefined,
})

const resolveChain = (options: ChatOptions): FallbackChain =>
  options.fallback ?? {
    primary: { provider: options.provider, model: options.model },
    fallbacks: [],
    maxRetries: 3,
    retryDelay: 2000,
    sleep: options.sleep,
  }

const DEFAULT_MAX_CONCURRENT = 4

type ProviderSlot = { active: number; waiters: (() => void)[] }

const providerSlots = new Map<string, ProviderSlot>()

const makeRelease = (slot: ProviderSlot): (() => void) => {
  let released = false
  return () => {
    if (released) return
    released = true
    const next = slot.waiters.shift()
    if (next) next()
    else slot.active -= 1
  }
}

const acquireProviderSlot = async (provider: string, limit: number): Promise<() => void> => {
  let slot = providerSlots.get(provider)
  if (slot === undefined) {
    slot = { active: 0, waiters: [] }
    providerSlots.set(provider, slot)
  }
  if (slot.active < limit) {
    slot.active += 1
    return makeRelease(slot)
  }
  await new Promise<void>((resolve) => slot?.waiters.push(resolve))
  return makeRelease(slot)
}

const streamTimeoutError = (url: string): ReturnType<typeof llmError> =>
  llmError('ProviderShared', 'stream', {
    _tag: 'Transport',
    message: `Provider stream timed out (${url})`,
    kind: 'timeout',
    url,
  })

const streamTarget = async function* (
  ctx: ProviderContext,
  request: ChatRequest,
  target: { provider: string; model: string },
  chain: FallbackChain,
): AsyncGenerator<StreamChunk, void, unknown> {
  const resolved = resolveRoute(ctx.registry, target.provider, target.model)
  const release = await acquireProviderSlot(
    target.provider,
    resolved.route.maxConcurrent ?? DEFAULT_MAX_CONCURRENT,
  )
  try {
    const protocol = protocolFor(resolved.route.protocol)
    const internal = buildInternalRequest(request, target.provider, target.model)
    const body = protocol.buildBody(internal, resolved.compat ? { compat: resolved.compat } : {})
    const url = `${resolved.route.baseURL}${resolved.route.path}`
    const authHeader = resolved.route.auth.type === 'bearer' ? resolved.route.auth.apiKey : ''
    const stream = await withRetry(
      () =>
        httpPost({
          url,
          body,
          headers: { authorization: `Bearer ${authHeader}`, ...resolved.route.headers() },
          signal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
        }),
      { maxRetries: chain.maxRetries, sleep: chain.sleep, initialDelayMs: chain.retryDelay },
    )
    let state = protocol.initialStepState()
    const timeoutController = new AbortController()
    let timedOut = false
    timeoutController.signal.addEventListener(
      'abort',
      () => {
        timedOut = true
      },
      { once: true },
    )
    const streamSignal = ctx.signal
      ? AbortSignal.any([ctx.signal, timeoutController.signal])
      : timeoutController.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = (ms: number): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => timeoutController.abort(), ms)
    }
    try {
      arm(ctx.streamTimeouts?.firstEventMs ?? STREAM_FIRST_EVENT_TIMEOUT_MS)
      for await (const frame of sseFraming(stream, streamSignal)) {
        arm(ctx.streamTimeouts?.idleMs ?? STREAM_IDLE_TIMEOUT_MS)
        const chunk = protocol.parseChunk(resolved.route.id, frame)
        const result = protocol.step(state, chunk)
        state = result.state
        for (const event of result.events) {
          const sc = toStreamChunk(event)
          if (sc !== null) yield sc
        }
      }
      if (timedOut) throw streamTimeoutError(url)
    } catch (error) {
      if (timedOut) throw streamTimeoutError(url)
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    for (const event of protocol.finalizeStream(state).events) {
      const sc = toStreamChunk(event)
      if (sc !== null) yield sc
    }
  } finally {
    release()
  }
}

const chatStream = async function* (
  ctx: ProviderContext,
  request: ChatRequest,
  options: ChatOptions,
): AsyncGenerator<StreamChunk, void, unknown> {
  const chain = resolveChain(options)
  const targets = chainTargets(chain)
  let started = false
  let lastError: unknown

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]
    if (target === undefined) continue
    const guard = guardRouteTarget(ctx.registry, target, i === 0)
    if (guard.kind === 'skip') {
      lastError = guard.error
      continue
    }
    try {
      for await (const sc of streamTarget(ctx, request, target, chain)) {
        started = true
        yield sc._tag === 'usage' ? { ...sc, provider: target.provider, model: target.model } : sc
      }
      return
    } catch (error) {
      lastError = error
      if (started || !shouldFallOver(error)) throw error
    }
  }
  throw lastError
}

type UsageTokens = Omit<LlmCallUsage, 'provider' | 'model'> &
  Partial<Pick<LlmCallUsage, 'provider' | 'model'>>

type CollectedStream = {
  text: string
  usage?: UsageTokens
}

const usageOfChunk = (chunk: StreamChunk): UsageTokens | undefined =>
  chunk._tag === 'usage'
    ? {
        inputTokens: chunk.inputTokens,
        outputTokens: chunk.outputTokens,
        ...(chunk.cacheRead !== undefined ? { cacheRead: chunk.cacheRead } : {}),
        ...(chunk.provider !== undefined ? { provider: chunk.provider } : {}),
        ...(chunk.model !== undefined ? { model: chunk.model } : {}),
      }
    : undefined

const usageRecord = (
  usage: UsageTokens,
  requested: { provider: string; model: string },
): LlmCallUsage => ({
  provider: usage.provider ?? requested.provider,
  model: usage.model ?? requested.model,
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  ...(usage.cacheRead !== undefined ? { cacheRead: usage.cacheRead } : {}),
})

const collectStreamResult = async (
  stream: AsyncIterable<StreamChunk>,
  opts?: { throwOnErrorChunk?: boolean },
): Promise<CollectedStream> => {
  let text = ''
  let usage: UsageTokens | undefined
  for await (const chunk of stream) {
    if (chunk._tag === 'text') {
      text += chunk.text
    } else if (chunk._tag === 'usage') {
      usage = usageOfChunk(chunk)
    } else if (opts?.throwOnErrorChunk === true && chunk._tag === 'error') {
      throw new Error(chunk.error.message)
    }
  }
  return { text, ...(usage ? { usage } : {}) }
}

const chat = async (
  ctx: ProviderContext,
  request: ChatRequest,
  options: ChatOptions,
  opts?: { onUsage?: LlmUsageListener },
): Promise<string> => {
  const collected = await collectStreamResult(chatStream(ctx, request, options))
  const usage = collected.usage
  if (usage && opts?.onUsage) opts.onUsage(usageRecord(usage, options))
  return collected.text
}

export type { ChatOptions, ProviderContext }
export {
  buildInternalRequest,
  chat,
  chatStream,
  collectStreamResult,
  toInternalMessage,
  toStreamChunk,
  usageOfChunk,
  usageRecord,
}
