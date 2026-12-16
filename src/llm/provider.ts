import type {
  ContentPart as ChatContentPart,
  ChatMessage,
  ChatRequest,
  ChatTool,
  LlmCallUsage,
  LlmUsageListener,
  StreamChunk,
} from '../shared/types/llm.js'
import type { StepState } from './protocols/openai-compat.js'
import {
  bodyFrom,
  finalizeStream,
  initialStepState,
  parseChunk,
  step,
} from './protocols/openai-compat.js'
import type { Registry } from './registry.js'
import { resolveRoute } from './registry.js'
import { withRetry } from './retry.js'
import type { FallbackChain } from './routing.js'
import { chainTargets, guardRouteTarget, shouldFallOver } from './routing.js'
import type { StreamEvent } from './schema/events.js'
import type { ContentPart, InternalRequest, Message, ToolDefinition } from './schema/messages.js'
import { model as makeModel } from './schema/options.js'
import { httpPost, sseFraming } from './transport.js'

type ProviderContext = {
  registry: Registry
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

const safeParseArgs = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** Map a shared ChatMessage to the internal Message shape. */
const toInternalMessage = (msg: ChatMessage): Message => {
  // tool role messages carry tool result text — MUST handle before the
  // string-content early return below, because context.ts serialises tool
  // result output to a JSON string (msg.content is a string for tool msgs).
  // If this runs after the early return, toolCallId is lost and the provider
  // receives a tool message without tool_call_id → "invalid tool_call_id".
  if (msg.role === 'tool' && msg.toolCallId !== undefined) {
    const text =
      typeof msg.content === 'string'
        ? msg.content
        : (msg.content as ChatContentPart[]).map((p) => (p.type === 'text' ? p.text : '')).join('')
    return {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          id: msg.toolCallId,
          name: 'tool',
          result: { type: 'text', value: text },
        },
      ],
    }
  }
  if (typeof msg.content === 'string') {
    return { role: msg.role, content: [{ type: 'text', text: msg.content }] }
  }
  const parts: ContentPart[] = (msg.content as ChatContentPart[]).map((p) => {
    if (p.type === 'text') return { type: 'text' as const, text: p.text }
    // 图片数据必须送达 provider：此前降级为 `[image: <mediaType>]` 文本占位符，
    // base64 静默丢弃——模型收到的只是一行文字，多模态能力在最后一公里失效
    // （前端附件/持久化/token 估算全部就绪，唯独此处丢数据）。
    return { type: 'image' as const, mediaType: p.mediaType, data: p.data }
  })
  // assistant messages may carry tool_calls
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

/** Map a rich StreamEvent to the shared, agent-facing StreamChunk. */
const toStreamChunk = (event: StreamEvent): StreamChunk | null => {
  switch (event.type) {
    case 'text-delta':
      return { _tag: 'text', text: event.text }
    case 'tool-input-start':
      return { _tag: 'tool_call_start', id: event.id, name: event.name }
    case 'tool-input-delta':
      return { _tag: 'tool_call_delta', id: event.id, argumentsDelta: event.text }
    case 'tool-input-end':
      // Redundant: the finalized `tool-call` event below carries the complete
      // parsed input and maps to tool_call_end. Emitting both would duplicate
      // the end signal per tool call.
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
  /** Override sleep for retry testing. */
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

/** Open a (retryable) connection to one target route and stream its StreamChunks. */
const streamTarget = async function* (
  ctx: ProviderContext,
  request: ChatRequest,
  target: { provider: string; model: string },
  chain: FallbackChain,
): AsyncGenerator<StreamChunk, void, unknown> {
  const resolved = resolveRoute(ctx.registry, target.provider, target.model)
  const internal = buildInternalRequest(request, target.provider, target.model)
  const body = bodyFrom(internal)
  const url = `${resolved.route.baseURL}${resolved.route.path}`
  const authHeader = resolved.route.auth.type === 'bearer' ? resolved.route.auth.apiKey : ''
  // Retry only the connection (the fetch). Once streaming begins, errors propagate.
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
  let state: StepState = initialStepState()
  for await (const frame of sseFraming(stream)) {
    const chunk = parseChunk(resolved.route.id, frame)
    const result = step(state, chunk)
    state = result.state
    for (const event of result.events) {
      const sc = toStreamChunk(event)
      if (sc !== null) yield sc
    }
  }
  // Stream ended without a trailing usage chunk — finalize (no-op if already finished).
  for (const event of finalizeStream(state).events) {
    const sc = toStreamChunk(event)
    if (sc !== null) yield sc
  }
}

/**
 * Stream a chat request incrementally as agent-facing StreamChunk values.
 * Retries/falls over only BEFORE the first chunk is yielded; once streaming
 * begins, errors propagate to the caller (per spec §7.6 fall-over policy).
 */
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
        // usage chunk 标注实际服务路由：回退链在首个 chunk 前切到 fallback 目标后，
        // 记账/定价必须归属到真正产出该用量的 provider/模型（价目可能不同）。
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

/** 消费 LLM 流并拼接全部 text chunk 为最终文本。
 *  默认吞掉流中的 error chunk（返回已累积的半截文本）——chat() 的既有口径，
 *  标题生成（fire-and-forget、错误全吞降级回退标题）等调用依赖该隐式降级；
 *  需要严格失败语义的调用方（如 compact 摘要）传 throwOnErrorChunk: true，
 *  首个 error chunk 即抛其 message。
 *
 *  collectStreamResult 是同一遍历的完整版本：额外返回 usage，供侧信道调用
 *  （摘要/记忆/顾问/标题）记账——此前这些调用丢弃 usage chunk，成本面板与
 *  预算护栏看不到它们。 */
/** 账本记录（LlmCallUsage）去掉路由归属后的 token 部分；usage chunk 自带实际
 *  服务路由（chatStream 回退后标注）时附带 provider/model，否则由记账边界的
 *  usageRecord 归请求路由。 */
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

/** 账本记录归属：usage 自带实际服务路由时用它，否则归请求路由。主循环与
 *  compact / memory / 标题等侧信道调用点共用——此前各处一律归请求路由，回退
 *  目标实际服务的调用按请求路由的价目记账。 */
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

/** Non-streaming chat: consume the stream and return the final text.
 *  不传 throwOnErrorChunk：保持吞错现状（error chunk 静默终止累积、返回半截文本）。
 *  onUsage：流中的 usage 归属到实际服务路由（回退目标服务时归该目标，见
 *  usageRecord）上报——标题生成等侧信道调用经此记账；监听器同步且自行降级。 */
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
