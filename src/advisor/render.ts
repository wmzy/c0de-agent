import type { Message, MessageContent } from '../shared/types/message.js'
import { redactSecretText } from '../shared/utils/secret-redact.js'
import { headChars } from '../shared/utils/string.js'

const MAX_TEXT_CHARS = 4000
const MAX_THINKING_CHARS = 1500
const MAX_TOOL_SNIPPET_CHARS = 200
const MAX_TRACKED_SESSIONS = 512

const TRUNCATED_SUFFIX = '…[truncated]'

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${headChars(text, max)}${TRUNCATED_SUFFIX}`
}

function firstLine(output: string): string {
  const trimmed = output.trim()
  const line = trimmed.split('\n')[0] ?? ''
  return line
}

function renderToolCall(part: Extract<MessageContent, { _tag: 'tool_call' }>): string {
  let args: string
  try {
    args = JSON.stringify(part.input) ?? ''
  } catch {
    args = ''
  }
  return `tool_call \`${part.tool}\`(${truncate(redactSecretText(args), MAX_TOOL_SNIPPET_CHARS)})`
}

function renderToolResult(part: Extract<MessageContent, { _tag: 'tool_result' }>): string {
  const out = part.output
  const text =
    out._tag === 'error'
      ? out.error
      : out._tag === 'permission_required'
        ? out.reason
        : (out.output ?? '')
  const flag =
    out._tag === 'error'
      ? ' [error]'
      : out._tag === 'permission_required'
        ? ' [permission_required]'
        : ''
  const line = truncate(redactSecretText(firstLine(text)), MAX_TOOL_SNIPPET_CHARS)
  return `tool_result \`${part.tool}\`${flag}: ${line}`
}

function renderContentPart(part: MessageContent): string | null {
  switch (part._tag) {
    case 'text':
      return truncate(redactSecretText(part.text), MAX_TEXT_CHARS)
    case 'thinking':
      return `thinking: ${truncate(redactSecretText(part.text), MAX_THINKING_CHARS)}`
    case 'steering':
      return `steering: ${truncate(redactSecretText(part.text), MAX_TEXT_CHARS)}`
    case 'tool_call':
      return renderToolCall(part)
    case 'tool_result':
      return renderToolResult(part)
    case 'image':
      return `image ${part.mediaType} (bytes omitted)`
    default:
      return null
  }
}

export function renderMessageBlock(message: Message): string | null {
  const parts = message.content.map(renderContentPart).filter((p): p is string => p !== null)
  if (parts.length === 0) return null
  return `### Session update (${message.role})\n\n${parts.join('\n\n')}`
}

export interface AdvisorDeltaRenderer {
  render: (sessionId: string, messages: Message[]) => string | null
}

export function createDeltaRenderer(): AdvisorDeltaRenderer {
  const seenCounts = new Map<string, number>()
  return {
    render(sessionId, messages) {
      if (messages.length === 0) return null
      const seen = seenCounts.get(sessionId) ?? 0
      const start = messages.length < seen ? 0 : seen
      const blocks: string[] = []
      for (let i = start; i < messages.length; i++) {
        const block = renderMessageBlock(messages[i] as Message)
        if (block) blocks.push(block)
      }
      seenCounts.set(sessionId, messages.length)
      if (seenCounts.size > MAX_TRACKED_SESSIONS) seenCounts.clear()
      return blocks.length > 0 ? blocks.join('\n\n') : null
    },
  }
}
