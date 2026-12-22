import type { MessageRole } from '@shared/types/base.js'
import type { Message, MessageContent } from '@shared/types/message.js'
import type { ToolResult } from '@shared/types/tool.js'
import { sanitizeToolResult } from '@/components/session/tools/toolShape.js'

export type RenderBlock =
  | { type: 'text'; role: MessageRole; text: string; partIndex: number }
  | { type: 'thinking'; text: string; partIndex: number }
  | { type: 'steering'; text: string; partIndex: number }
  | { type: 'image'; mediaType: string; data: string; partIndex: number }
  | {
      type: 'tool'
      id: string
      tool: string
      input: unknown
      status: 'running' | 'completed' | 'error' | 'paused'
      output?: ToolResult
    }

type ToolBlock = Extract<RenderBlock, { type: 'tool' }>

export function normalizeParts(message: Message): RenderBlock[] {
  const blocks: RenderBlock[] = []
  const toolIndex = new Map<string, number>()

  message.content.forEach((part, partIndex) => {
    switch (part._tag) {
      case 'text':
        blocks.push({ type: 'text', role: message.role, text: part.text, partIndex })
        break
      case 'thinking':
        blocks.push({ type: 'thinking', text: part.text, partIndex })
        break
      case 'steering':
        blocks.push({ type: 'steering', text: part.text, partIndex })
        break
      case 'image':
        blocks.push({
          type: 'image',
          mediaType: part.mediaType,
          data: part.data,
          partIndex,
        })
        break
      case 'tool_call': {
        const tb: ToolBlock = {
          type: 'tool',
          id: part.id,
          tool: part.tool,
          input: part.input,
          status: 'running',
        }
        toolIndex.set(part.id, blocks.length)
        blocks.push(tb)
        break
      }
      case 'tool_result': {
        const output = sanitizeToolResult(part.output)
        const status = resultStatus(output)
        const idx = toolIndex.get(part.id)
        if (idx !== undefined) {
          const tb = blocks[idx] as ToolBlock
          tb.status = status
          tb.output = output
          if (!tb.tool) tb.tool = part.tool || 'tool'
        } else {
          blocks.push({
            type: 'tool',
            id: part.id,
            tool: part.tool || 'tool',
            input: null,
            status,
            output,
          })
        }
        break
      }
    }
  })
  return blocks
}

function resultStatus(output: ToolResult): 'completed' | 'error' | 'paused' {
  switch (output._tag) {
    case 'success':
    case 'truncated':
      return 'completed'
    case 'error':
      return 'error'
    case 'permission_required':
      return 'paused'
  }
}

export function mergeToolMessages(messages: Message[]): Message[] {
  if (messages.length === 0) return messages
  const out: Message[] = messages.map((m) => ({ ...m, content: [...m.content] }))
  const callIndex = new Map<string, number>()
  for (let i = 0; i < out.length; i++) {
    const m = out[i]
    if (m?.role !== 'assistant') continue
    for (const p of m.content) {
      if (p._tag === 'tool_call' && p.id) callIndex.set(p.id, i)
    }
  }
  const drop = new Set<number>()
  for (let i = 0; i < out.length; i++) {
    const m = out[i]
    if (m?.role !== 'tool') continue
    const remaining: MessageContent[] = []
    for (const p of m.content) {
      if (p._tag !== 'tool_result') {
        remaining.push(p)
        continue
      }
      const ai = callIndex.get(p.id)
      const assistant = ai === undefined ? undefined : out[ai]
      if (!assistant) {
        remaining.push(p)
        continue
      }
      const has = assistant.content.some((q) => q._tag === 'tool_result' && q.id === p.id)
      if (has) continue
      assistant.content.push(p)
    }
    if (remaining.length === m.content.length) continue
    if (remaining.length === 0) drop.add(i)
    else m.content = remaining
  }
  return out.filter((_, i) => !drop.has(i))
}

const SUBAGENT_MENTION_PREFIX_RE = /^\[User requested subagent\(s\): [^\]]*\]\n\n/

function messageSignature(message: Message): string {
  const parts: string[] = []
  for (const part of message.content) {
    switch (part._tag) {
      case 'text': {
        const text =
          message.role === 'user' ? part.text.replace(SUBAGENT_MENTION_PREFIX_RE, '') : part.text
        if (text) parts.push(`t:${text}`)
        break
      }
      case 'steering':
        if (part.text) parts.push(`s:${part.text}`)
        break
      case 'tool_call':
        parts.push(`c:${part.id}`)
        break
      case 'image':
        parts.push(`i:${part.mediaType}:${part.data.length}`)
        break
      case 'thinking':
      case 'tool_result':
        break
    }
  }
  return `${message.role}\u0000${parts.join('\u0001')}`
}

export function mergeSessionMessages(history: Message[], optimistic: Message[]): Message[] {
  if (optimistic.length === 0) return mergeToolMessages(history)
  const persisted = new Map<string, number>()
  for (const m of history) {
    const key = messageSignature(m)
    persisted.set(key, (persisted.get(key) ?? 0) + 1)
  }
  const pending: Message[] = []
  for (const m of optimistic) {
    const key = messageSignature(m)
    const left = persisted.get(key) ?? 0
    if (left > 0) {
      persisted.set(key, left - 1)
      continue
    }
    pending.push(m)
  }
  return mergeToolMessages([...history, ...pending])
}
