import type { JSONSchema } from './base.js'

/** Supported LLM provider protocols. */
type ProviderProtocol = 'openai' | 'anthropic' | 'google' | 'openai-compat'

/** Why a model response ended. Protocol-agnostic; mirrored by each provider. */
type FinishReason = 'stop' | 'length' | 'tool-calls' | 'content-filter' | 'error' | 'unknown'

/** Provider configuration entry. */
type ProviderConfig = {
  name: string
  protocol: ProviderProtocol
  apiKey: string
  baseURL?: string
  models?: Record<string, ModelOverride>
}

/** Per-model configuration overrides. */
type ModelOverride = {
  /** 是否在会话模型选择器中启用。省略或 true 为启用；false 为禁用（仍保留记录）。 */
  enabled?: boolean
  contextWindow?: number
  maxOutput?: number
  supportsTools?: boolean
  supportsVision?: boolean
  supportsThinking?: boolean
  costPer1kInput?: number
  costPer1kOutput?: number
}

/** Static model capability descriptor. */
type ModelCapabilities = {
  contextWindow: number
  maxOutput: number
  supportsTools: boolean
  supportsVision: boolean
  supportsThinking: boolean
  costPer1kInput: number
  costPer1kOutput: number
}

/** Role tag for multi-model routing. */
type ModelRole =
  | { readonly _tag: 'default' }
  | { readonly _tag: 'smol' }
  | { readonly _tag: 'slow' }
  | { readonly _tag: 'plan' }
  | { readonly _tag: 'commit' }

/** Content part for multimodal messages (text or image). */
type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: string; data: string }

/** Protocol-level chat message sent to the LLM provider. */
type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ContentPart[]
  toolCallId?: string
  toolCalls?: { id: string; name: string; arguments: string }[]
}

/** Tool definition as sent to the LLM provider. */
type ChatTool = {
  name: string
  description: string
  parameters: JSONSchema
}

/** Request to the LLM provider. */
type ChatRequest = {
  model: string
  messages: ChatMessage[]
  tools?: ChatTool[]
  /** 强制工具调用策略；缺省 = 'auto'（仅当携带 tools 时生效）。
   *  供必须产出结构化工具调用的内部管线（memory 提取/整合）使用，
   *  'required' 逼模型走 tool call 而非自由文本。 */
  toolChoice?: 'auto' | 'required'
  stream: true
  maxTokens?: number
  temperature?: number
  system?: string
}

/**
 * Streaming chunk from the LLM provider.
 * Tool calls stream in three phases: start → delta(s) → end.
 * The LLM package normalizes all provider formats to this union.
 */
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
      /** 产出该用量的路由。chatStream 在回退链切到 fallback 目标后标注实际服务方
       *  （可能与请求路由不同）；记账与定价必须归属到它。 */
      provider?: string
      model?: string
    }
  | { _tag: 'done'; finishReason?: FinishReason }
  | {
      _tag: 'error'
      error: { message: string; retryable?: boolean; classification?: 'context-overflow' }
    }

/**
 * 一次 LLM 调用的用量 + 归属（侧信道调用记账用）。
 * 主循环经 manageSegment 记账；memory/advisor/compaction/assist 等旁路调用
 * 经 LlmUsageListener 把用量补进 usage_events，预算护栏与成本面板才看得到。
 */
type LlmCallUsage = {
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheRead?: number
}

/** 侧信道调用的用量回调（同步，写入失败由监听器自行降级）。 */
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
  ProviderConfig,
  ProviderProtocol,
  StreamChunk,
}
