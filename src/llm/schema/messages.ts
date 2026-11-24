import type { JsonSchema, ProviderMetadata, ToolCallID } from './ids.js'
import type { GenerationOptions, HttpOptions, Model, ProviderOptions } from './options.js'

type SystemPart = {
  type: 'text'
  text: string
  metadata?: Record<string, unknown>
}

type TextPart = {
  type: 'text'
  text: string
  providerMetadata?: ProviderMetadata
}

type ReasoningPart = {
  type: 'reasoning'
  text: string
  encrypted?: string
  providerMetadata?: ProviderMetadata
}

type ToolCallPart = {
  type: 'tool-call'
  id: ToolCallID
  name: string
  input: unknown
  providerMetadata?: ProviderMetadata
}

type ToolResultValue =
  | { type: 'json'; value: unknown }
  | { type: 'text'; value: unknown }
  | { type: 'error'; value: unknown }

type ToolResultPart = {
  type: 'tool-result'
  id: ToolCallID
  name: string
  result: ToolResultValue
  providerMetadata?: ProviderMetadata
}

type ImagePart = {
  type: 'image'
  mediaType: string
  /** base64 编码（不含 `data:` 前缀）。 */
  data: string
  providerMetadata?: ProviderMetadata
}

type ContentPart = TextPart | ReasoningPart | ToolCallPart | ToolResultPart | ImagePart

type MessageRole = 'system' | 'user' | 'assistant' | 'tool'

type Message = {
  id?: string
  role: MessageRole
  content: ContentPart[]
  metadata?: Record<string, unknown>
}

const messageUser = (text: string): Message => ({
  role: 'user',
  content: [{ type: 'text', text }],
})

const messageAssistant = (text: string): Message => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
})

const messageSystem = (text: string): Message => ({
  role: 'system',
  content: [{ type: 'text', text }],
})

type ToolDefinition = {
  name: string
  description: string
  inputSchema: JsonSchema
  outputSchema?: JsonSchema
}

type ToolChoice =
  | { type: 'auto' }
  | { type: 'none' }
  | { type: 'required' }
  | { type: 'tool'; name: string }

type InternalRequest = {
  id?: string
  model: Model
  system: SystemPart[]
  messages: Message[]
  tools: ToolDefinition[]
  toolChoice?: ToolChoice
  generation?: GenerationOptions
  providerOptions?: ProviderOptions
  http?: HttpOptions
}

/** Immutable patch of an InternalRequest. */
const requestUpdate = (req: InternalRequest, patch: Partial<InternalRequest>): InternalRequest => ({
  ...req,
  ...patch,
})

export type {
  ContentPart,
  ImagePart,
  InternalRequest,
  Message,
  MessageRole,
  ReasoningPart,
  SystemPart,
  TextPart,
  ToolCallPart,
  ToolChoice,
  ToolDefinition,
  ToolResultPart,
  ToolResultValue,
}
export { messageAssistant, messageSystem, messageUser, requestUpdate }
