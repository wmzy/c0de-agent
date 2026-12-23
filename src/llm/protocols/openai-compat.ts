import type { OpenAICompatConfig } from '../../shared/types/llm.js'
import { llmError } from '../schema/errors.js'
import type { StreamEvent } from '../schema/events.js'
import type { FinishReason, ProviderMetadata } from '../schema/ids.js'
import type { ContentPart, InternalRequest, Message, ToolDefinition } from '../schema/messages.js'
import type { GenerationOptions } from '../schema/options.js'
import type {
  ProtocolBuildOptions,
  ProtocolModule,
  ProtocolRoute,
  ProtocolRouteConfig,
} from './types.js'
import {
  type LifecycleState,
  finish as lifecycleFinish,
  initial as lifecycleInitial,
  reasoningDelta,
  textDelta,
} from './utils/lifecycle.js'
import {
  appendOrStart,
  empty as emptyTools,
  finishAll,
  type ToolStreamState,
} from './utils/tool-stream.js'

type OpenAIChatRole = 'system' | 'developer' | 'user' | 'assistant' | 'tool'

type OpenAIContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

type OpenAIMessage = {
  role: OpenAIChatRole
  content: string | OpenAIContentPart[]
  tool_call_id?: string
  tool_calls?: {
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }[]
}

type OpenAITool = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

type OpenAIBody = {
  model: string
  messages: OpenAIMessage[]
  tools?: OpenAITool[]
  tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } }
  stream: true
  max_tokens?: number
  max_completion_tokens?: number
  temperature?: number
  top_p?: number
  stream_options?: { include_usage: boolean }
  prompt_cache_key?: string
  reasoning_effort?: string
  enable_thinking?: boolean
  [key: string]: unknown
}

const joinSystem = (request: InternalRequest): string =>
  request.system.map((p) => p.text).join('\n\n')

const toOpenAIContent = (part: ContentPart): OpenAIContentPart => {
  if (part.type === 'text') return { type: 'text', text: part.text }
  if (part.type === 'image') {
    return {
      type: 'image_url',
      image_url: { url: `data:${part.mediaType};base64,${part.data}` },
    }
  }
  return { type: 'text', text: '' }
}

const messageToOpenAI = (msg: Message, compat: OpenAICompatConfig = {}): OpenAIMessage => {
  if (msg.role === 'system') {
    return {
      role: compat.supportsDeveloperRole === true ? 'developer' : 'system',
      content: msg.content.map((p) => (p.type === 'text' ? p.text : '')).join(''),
    }
  }
  if (msg.role === 'tool') {
    const toolPart = msg.content.find((p) => p.type === 'tool-result')
    const images = msg.content.filter(
      (p): p is Extract<ContentPart, { type: 'image' }> => p.type === 'image',
    )
    if (toolPart && toolPart.type === 'tool-result') {
      const text =
        toolPart.result.type === 'text'
          ? String(toolPart.result.value)
          : JSON.stringify(toolPart.result.value)
      if (images.length > 0) {
        return {
          role: 'tool',
          content: [{ type: 'text', text }, ...images.map((img) => toOpenAIContent(img))],
          tool_call_id: toolPart.id,
        }
      }
      return { role: 'tool', content: text, tool_call_id: toolPart.id }
    }
    return { role: 'tool', content: '' }
  }
  const textParts = msg.content.filter((p) => p.type === 'text')
  const toolCalls = msg.content.filter(
    (p): p is Extract<ContentPart, { type: 'tool-call' }> => p.type === 'tool-call',
  )
  const content: OpenAIContentPart[] | string =
    msg.role === 'user'
      ? msg.content.filter((p) => p.type === 'text' || p.type === 'image').map(toOpenAIContent)
      : textParts.map((p) => (p.type === 'text' ? p.text : '')).join('')
  const message: OpenAIMessage = {
    role: msg.role as OpenAIChatRole,
    content,
  }
  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls.map((tc) => ({
      id: tc.id,
      type: 'function' as const,
      function: { name: tc.name, arguments: JSON.stringify(tc.input ?? {}) },
    }))
  }
  return message
}

const toolToOpenAI = (tool: ToolDefinition): OpenAITool => ({
  type: 'function',
  function: {
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  },
})

const bodyFrom = (request: InternalRequest, options?: ProtocolBuildOptions): OpenAIBody => {
  const compat = options?.compat ?? {}
  const systemText = joinSystem(request)
  const messages: OpenAIMessage[] = []
  if (systemText.length > 0) {
    messages.push({
      role: compat.supportsDeveloperRole === true ? 'developer' : 'system',
      content: systemText,
    })
  }
  for (const msg of request.messages) {
    messages.push(messageToOpenAI(msg, compat))
  }
  const generation: GenerationOptions | undefined = request.generation
  const body: OpenAIBody = {
    model: request.model.id,
    messages,
    stream: true,
    stream_options: { include_usage: true },
  }
  if (request.tools.length > 0) {
    body.tools = request.tools.map(toolToOpenAI)
    if (request.toolChoice !== undefined) {
      body.tool_choice =
        request.toolChoice.type === 'tool'
          ? { type: 'function', function: { name: request.toolChoice.name } }
          : request.toolChoice.type
    }
  }
  if (generation?.maxTokens !== undefined) {
    if (compat.maxTokensField === 'max_completion_tokens') {
      body.max_completion_tokens = generation.maxTokens
    } else {
      body.max_tokens = generation.maxTokens
    }
  }
  if (generation?.temperature !== undefined) body.temperature = generation.temperature
  if (generation?.topP !== undefined) body.top_p = generation.topP
  if (generation?.promptCacheKey !== undefined) body.prompt_cache_key = generation.promptCacheKey
  if (generation?.reasoningEffort !== undefined) {
    const param = compat.reasoningParam ?? generation.reasoningParam ?? 'reasoning_effort'
    if (param === 'reasoning_effort') body.reasoning_effort = generation.reasoningEffort
    else if (param === 'enable_thinking')
      body.enable_thinking = generation.reasoningEffort !== 'low'
  }
  if (compat.extraBody !== undefined) {
    Object.assign(body, compat.extraBody)
  }
  return body
}

type OpenAIDelta = {
  content?: string
  reasoning_content?: string
  reasoning?: string
  tool_calls?: {
    index: number
    id?: string
    function?: { name?: string; arguments?: string }
  }[]
}

type OpenAIChoice = {
  delta?: OpenAIDelta
  finish_reason?: string | null
}

type OpenAIStreamChunk = {
  choices?: OpenAIChoice[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
  }
}

const mapFinishReason = (raw: string | null | undefined): FinishReason => {
  switch (raw) {
    case 'stop':
      return 'stop'
    case 'length':
      return 'length'
    case 'tool_calls':
    case 'function_call':
      return 'tool-calls'
    case 'content_filter':
      return 'content-filter'
    default:
      return 'unknown'
  }
}

type StepState = {
  lifecycle: LifecycleState
  tools: ToolStreamState
  pendingFinish: FinishReason | null
  finalized: boolean
}

const initialStepState = (): StepState => ({
  lifecycle: lifecycleInitial(),
  tools: emptyTools(),
  pendingFinish: null,
  finalized: false,
})

const mapUsage = (raw: NonNullable<OpenAIStreamChunk['usage']>) => ({
  inputTokens: raw.prompt_tokens,
  outputTokens: raw.completion_tokens,
  cacheReadInputTokens: raw.prompt_tokens_details?.cached_tokens,
  totalTokens: raw.total_tokens,
  providerMetadata: { openai: raw } as ProviderMetadata,
})

const finalize = (
  lifecycle: LifecycleState,
  events: StreamEvent[],
  reason: FinishReason,
  usage?: ReturnType<typeof mapUsage>,
): LifecycleState => lifecycleFinish(lifecycle, events, { reason, usage }).state

const step = (
  state: StepState,
  chunk: OpenAIStreamChunk,
): { state: StepState; events: StreamEvent[]; done: boolean } => {
  if (state.finalized) {
    return { state, events: [], done: true }
  }
  const events: StreamEvent[] = []
  let lifecycle = state.lifecycle
  let tools = state.tools
  let pendingFinish = state.pendingFinish
  let done = false
  let finalized = false

  const choice = chunk.choices?.[0]
  if (choice !== undefined && choice.delta !== undefined) {
    const delta = choice.delta
    if (delta.content !== undefined && delta.content.length > 0) {
      lifecycle = textDelta(lifecycle, events, 'text-main', delta.content).state
    }
    const reasoning = delta.reasoning_content ?? delta.reasoning
    if (reasoning !== undefined && reasoning.length > 0) {
      lifecycle = reasoningDelta(lifecycle, events, 'reasoning-main', reasoning).state
    }
    if (delta.tool_calls !== undefined) {
      for (const tc of delta.tool_calls) {
        const outcome = appendOrStart(tools, {
          index: tc.index,
          id: tc.id,
          name: tc.function?.name,
          argumentsDelta: tc.function?.arguments,
        })
        tools = outcome.state
        events.push(...outcome.events)
      }
    }
    if (
      choice.finish_reason !== undefined &&
      choice.finish_reason !== null &&
      choice.finish_reason !== ''
    ) {
      const finishTools = finishAll(tools)
      tools = finishTools.state
      events.push(...finishTools.events)
      pendingFinish = mapFinishReason(choice.finish_reason)
      if (chunk.usage !== undefined) {
        lifecycle = finalize(lifecycle, events, pendingFinish, mapUsage(chunk.usage))
        done = true
        finalized = true
        pendingFinish = null
      }
    }
  } else if (chunk.usage !== undefined) {
    const reason = pendingFinish ?? 'stop'
    lifecycle = finalize(lifecycle, events, reason, mapUsage(chunk.usage))
    done = true
    finalized = true
    pendingFinish = null
  }

  return { state: { lifecycle, tools, pendingFinish, finalized }, events, done }
}

const finalizeStream = (state: StepState): { events: StreamEvent[] } => {
  if (state.pendingFinish === null) return { events: [] }
  const events: StreamEvent[] = []
  const lifecycle = finalize(state.lifecycle, events, state.pendingFinish)
  void lifecycle
  return { events }
}

const parseChunk = (routeId: string, raw: string): OpenAIStreamChunk => {
  try {
    return JSON.parse(raw) as OpenAIStreamChunk
  } catch {
    throw llmError(routeId, 'stream', {
      _tag: 'InvalidProviderOutput',
      message: 'Invalid OpenAI stream event',
      raw,
    })
  }
}

type RouteConfig = ProtocolRouteConfig

const openAICompatRoute = (config: RouteConfig): ProtocolRoute => ({
  id: config.id,
  provider: config.provider,
  protocol: 'openai-compat',
  baseURL: config.baseURL,
  path: config.path ?? '/v1/chat/completions',
  headers: config.headers ?? (() => ({})),
  auth: { type: 'bearer', apiKey: config.apiKey },
  defaults: config.defaults,
})

const openAICompatProtocol: ProtocolModule = {
  protocol: 'openai-compat',
  createRoute: openAICompatRoute,
  buildBody: bodyFrom,
  parseChunk: (routeId, raw) => parseChunk(routeId, raw),
  initialStepState: () => initialStepState(),
  step: (state, chunk) =>
    step(state as StepState, chunk as OpenAIStreamChunk) as {
      state: unknown
      events: StreamEvent[]
      done: boolean
    },
  finalizeStream: (state) => finalizeStream(state as StepState),
}

export type {
  OpenAIBody,
  OpenAIChatRole,
  OpenAIChoice,
  OpenAIContentPart,
  OpenAIMessage,
  OpenAIStreamChunk,
  OpenAITool,
  RouteConfig,
  StepState,
}
export {
  bodyFrom,
  finalizeStream,
  initialStepState,
  mapFinishReason,
  openAICompatProtocol,
  openAICompatRoute,
  parseChunk,
  step,
}
