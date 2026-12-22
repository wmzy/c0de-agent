import { estimateTokens } from '../llm/token.js'
import type { Message, MessageContent } from '../shared/types/message.js'

export { estimateTokens }

const IMAGE_PART_TOKEN_ESTIMATE = 1100

const estimateMessageTokens = (content: MessageContent[]): number => {
  let total = 0
  for (const part of content) {
    switch (part._tag) {
      case 'text':
      case 'thinking':
      case 'steering':
        total += estimateTokens(part.text)
        break
      case 'tool_call':
        total += part.input === undefined ? 0 : estimateTokens(JSON.stringify(part.input))
        break
      case 'tool_result':
        total += part.output === undefined ? 0 : estimateTokens(JSON.stringify(part.output))
        break
      case 'image':
        total += IMAGE_PART_TOKEN_ESTIMATE
        break
    }
  }
  return total
}

function messageTokens(m: Message): number {
  if (m.tokenCount > 0) return m.tokenCount
  return estimateMessageTokens(m.content)
}

export { estimateMessageTokens, messageTokens }
