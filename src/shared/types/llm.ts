import type { JSONSchema } from './base.js'

type ProviderProtocol = 'openai' | 'anthropic' | 'google' | 'openai-compat'

type FinishReason = 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'error' | 'unknown'

type OpenAICompatConfig = {
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'
  reasoningParam?: 'reasoning_effort' | 'enable_thinking' | 'none'
  supportsDeveloperRole?: boolean
  extraBody?: Record<string, unknown>
}

type ProviderConfig = {
  name: string
  protocol: ProviderProtocol
  apiKey: string
  baseURL?: string
  models?: Record<string, ModelOverride>
  promptCacheKey?: boolean
  reasoningParam?: 'reasoning_effort' | 'enable_thinking' | 'none'
  compat?: OpenAICompatConfig
  maxConcurrent?: number
}

type ModelOverride = {
  enabled?: boolean
  contextWindow?: number
  maxOutput?: number
  supportsTools?: boolean
  supportsVision?: boolean
  supportsThinking?: boolean
  costPer1kInput?: number
  costPer1kOutput?: number
  cacheReadCostPer1kInput?: number
  cacheWriteCostPer1kInput?: number
  compat?: OpenAICompatConfig
}

type ModelCapabilities = {
  contextWindow: number
  maxOutput: number
  supportsTools: boolean
  supportsVision: boolean
  supportsThinking: boolean
  costPer1kInput: number
  costPer1kOutput: number
  cacheReadCostPer1kInput?: number
  cacheWriteCostPer1kInput?: number
}

type ModelRole =
  | { readonly _tag: 'default' }
  | { readonly _tag: 'smol' }
  | { readonly _tag: 'slow' }
  | { readonly _tag: 'plan' }
  | { readonly _tag: 'commit' }

type ContentPart =
  { type: 'text'; text: string } | { type: 'image'; mediaType: string; data: string }

type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ContentPart[]
  toolCallId?: string
  toolCalls?: { id: string; name: string; arguments: string }[]
}

type ChatTool = {
  name: string
  description: string
  parameters: JSONSchema
}

type ChatRequest = {
  model: string
  messages: ChatMessage[]
  tools?: ChatTool[]
  toolChoice?: 'auto' | 'required'
  stream: true
  maxTokens?: number
  temperature?: number
  system?: string
  promptCacheKey?: string
  reasoningEffort?: 'low' | 'medium' | 'high'
  reasoningParam?: 'reasoning_effort' | 'enable_thinking' | 'none'
}

type StreamChunk =
  | { _tag: 'text'; text: string }
  | { _tag: 'tool_call_start'; id: string; name: string }
  | { _tag: 'tool_call_delta'; id: string; argumentsDelta: string }
  | { _tag: 'tool_call_end'; id: string; argumentsFinal?: string }
  | { _tag: 'thinking'; text: string }
  | {
      _tag: 'usage'
      inputTokens: number
      outputTokens: number
      cacheRead?: number
      provider?: string
      model?: string
    }
  | { _tag: 'done'; finishReason?: FinishReason }
  | {
      _tag: 'error'
      error: { message: string; retryable?: boolean; classification?: 'context-overflow' }
    }

type LlmCallUsage = {
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheRead?: number
}

type LlmUsageListener = (usage: LlmCallUsage) => void

export type {
  ChatMessage,
  ChatRequest,
  ChatTool,
  ContentPart,
  FinishReason,
  LlmCallUsage,
  LlmUsageListener,
  ModelCapabilities,
  ModelOverride,
  ModelRole,
  OpenAICompatConfig,
  ProviderConfig,
  ProviderProtocol,
  StreamChunk,
}
