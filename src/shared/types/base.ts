type JSONSchema = {
  type?: string
  properties?: Record<string, JSONSchema>
  required?: string[]
  items?: JSONSchema | JSONSchema[]
  description?: string
  enum?: unknown[]
  additionalProperties?: boolean | JSONSchema
  allOf?: JSONSchema[]
  anyOf?: JSONSchema[]
  oneOf?: JSONSchema[]
  $ref?: string
  default?: unknown
  examples?: unknown[]
  [key: string]: unknown
}

type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

type SessionRef = {
  id: string
  cwd: string
}

export type { JSONSchema, MessageRole, SessionRef }
