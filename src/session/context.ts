import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { sessions } from '../db/schema.js'
import type { ChatMessage, ContentPart } from '../shared/types/llm.js'
import type { Message, MessageContent } from '../shared/types/message.js'
import type { ToolResult } from '../shared/types/tool.js'
import { getEntries } from './message.js'
import { getFileSnapshots, latestSnapshotsByPath, upsertFileSnapshot } from './snapshot.js'
import type { FileSnapshot, SessionEntry } from './types.js'

function sanitizeToolPairs(messages: ChatMessage[]): ChatMessage[] {
  const validCallIds = new Set<string>()
  for (const m of messages) {
    if (m.role === 'assistant' && m.toolCalls) {
      for (const tc of m.toolCalls) {
        if (tc.id) validCallIds.add(tc.id)
      }
    }
  }

  const answeredCallIds = new Set<string>()
  for (const m of messages) {
    if (m.role === 'tool' && m.toolCallId && validCallIds.has(m.toolCallId)) {
      answeredCallIds.add(m.toolCallId)
    }
  }

  const result: ChatMessage[] = []
  for (const m of messages) {
    if (m.role === 'assistant' && m.toolCalls) {
      const filtered = m.toolCalls.filter((tc) => tc.id)
      if (filtered.length === 0) {
        result.push({ role: 'assistant', content: m.content })
      } else {
        result.push({ ...m, toolCalls: filtered })
        for (const tc of filtered) {
          if (!answeredCallIds.has(tc.id)) {
            result.push({
              role: 'tool',
              toolCallId: tc.id,
              content: JSON.stringify({
                error: 'Tool execution was interrupted by server restart',
              }),
            })
          }
        }
      }
      continue
    }
    if (m.role === 'tool') {
      if (!m.toolCallId || !validCallIds.has(m.toolCallId)) {
        continue
      }
    }
    result.push(m)
  }
  return result
}

function serializeToolOutput(output: ToolResult): string {
  return JSON.stringify(output === undefined ? {} : output)
}

function messageToChatMessages(msg: Message): ChatMessage[] {
  const textParts = msg.content
    .filter((p) => p._tag === 'text' || p._tag === 'thinking')
    .map((p) => (p._tag === 'thinking' ? `<think>${p.text}</think>` : p.text))
    .join('')

  const toolCalls = msg.content
    .filter((p) => p._tag === 'tool_call')
    .map((p) => ({
      id: p.id,
      name: p.tool,
      arguments: JSON.stringify(p.input ?? {}),
    }))

  if (msg.role === 'tool') {
    const toolResults = msg.content.filter(
      (p): p is Extract<MessageContent, { _tag: 'tool_result' }> => p._tag === 'tool_result',
    )
    if (toolResults.length === 0) {
      return [{ role: 'tool', content: textParts || '' }]
    }
    return toolResults.map((p) => {
      const images =
        p.output && (p.output._tag === 'success' || p.output._tag === 'truncated')
          ? p.output.images
          : undefined
      if (images && images.length > 0) {
        const content: ContentPart[] = [
          { type: 'text', text: serializeToolOutput(p.output) },
          ...images.map((img) => ({
            type: 'image' as const,
            mediaType: img.mediaType,
            data: img.data,
          })),
        ]
        return { role: 'tool' as const, toolCallId: p.id, content }
      }
      return {
        role: 'tool' as const,
        toolCallId: p.id,
        content: serializeToolOutput(p.output),
      }
    })
  }

  const toolResultPart = msg.content.find((p) => p._tag === 'tool_result')
  const imageParts = msg.content.filter((p) => p._tag === 'image')

  if (imageParts.length > 0) {
    const parts: ContentPart[] = []
    if (textParts) parts.push({ type: 'text', text: textParts })
    for (const img of imageParts) {
      if (img._tag !== 'image') continue
      parts.push({ type: 'image', mediaType: img.mediaType, data: img.data })
    }
    const multimodal: ChatMessage = { role: msg.role, content: parts }
    if (toolCalls.length > 0) multimodal.toolCalls = toolCalls
    return [multimodal]
  }

  const chat: ChatMessage = {
    role: msg.role,
    content: textParts || (toolResultPart ? serializeToolOutput(toolResultPart.output) : ''),
  }

  if (toolCalls.length > 0) {
    chat.toolCalls = toolCalls
  }

  if (toolResultPart && toolResultPart._tag === 'tool_result') {
    chat.toolCallId = toolResultPart.id
    chat.content = serializeToolOutput(toolResultPart.output)
  }

  return [chat]
}

function entriesToChatMessages(entries: SessionEntry[], snapshots: FileSnapshot[]): ChatMessage[] {
  const messages: ChatMessage[] = []

  for (const entry of entries) {
    if (!('_tag' in entry)) {
      messages.push(...messageToChatMessages(entry))
      continue
    }

    switch (entry._tag) {
      case 'compaction':
      case 'squash':
        messages.push({ role: 'system', content: `[Compacted History]\n${entry.summary}` })
        break
      case 'branch_summary':
        messages.push({ role: 'system', content: `[Branch Context]\n${entry.summary}` })
        break
      case 'steering':
        messages.push({ role: 'system', content: entry.content })
        break
    }
  }

  return injectSnapshots(sanitizeToolPairs(messages), snapshots)
}

function injectSnapshots(messages: ChatMessage[], snapshots: FileSnapshot[]): ChatMessage[] {
  if (snapshots.length === 0) return messages

  const latestByPath = latestSnapshotsByPath(snapshots)

  const block = [...latestByPath.values()]
    .map((s) => `[Cached File: ${s.filePath}]\n\`\`\`\n${s.content}\n\`\`\``)
    .join('\n\n')

  const reminder = `<system-reminder>\n[Active File Snapshots — DO NOT re-read these files]\n${block}\n</system-reminder>`

  let lastUserIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUserIdx = i
      break
    }
  }
  if (lastUserIdx < 0) return messages
  const target = messages[lastUserIdx]
  if (!target) return messages

  const updated: ChatMessage =
    typeof target.content === 'string'
      ? { ...target, content: `${reminder}\n\n${target.content}` }
      : { ...target, content: [{ type: 'text', text: reminder }, ...target.content] }
  return [...messages.slice(0, lastUserIdx), updated, ...messages.slice(lastUserIdx + 1)]
}

function excludeUnfinishedTurn(
  entries: SessionEntry[],
  sinceId?: string,
  untilId?: string,
): SessionEntry[] {
  if (!sinceId || !untilId) return entries
  const sinceIdx = entries.findIndex((e) => e.id === sinceId)
  const untilIdx = entries.findIndex((e) => e.id === untilId)
  if (sinceIdx < 0 || untilIdx <= sinceIdx) return entries
  return entries.filter((_, i) => i <= sinceIdx || i > untilIdx)
}

async function getSessionContext(
  handle: DB,
  sessionId: string,
  cwd?: string,
): Promise<{ entries: SessionEntry[]; snapshots: FileSnapshot[] }> {
  if (cwd) await refreshStaleSnapshots(handle, sessionId, cwd)
  const [metaRows, entries, snapshots] = await Promise.all([
    handle.db
      .select({ metadata: sessions.metadata })
      .from(sessions)
      .where(eq(sessions.id, sessionId)),
    getEntries(handle, sessionId),
    getFileSnapshots(handle, sessionId),
  ])
  const meta = (metaRows[0]?.metadata ?? {}) as {
    unfinishedSinceEntryId?: string
    unfinishedUntilEntryId?: string
  }
  return {
    entries: excludeUnfinishedTurn(
      entries,
      meta.unfinishedSinceEntryId,
      meta.unfinishedUntilEntryId,
    ),
    snapshots,
  }
}

async function refreshStaleSnapshots(handle: DB, sessionId: string, cwd: string): Promise<void> {
  const snaps = await getFileSnapshots(handle, sessionId)
  for (const s of latestSnapshotsByPath(snaps).values()) {
    const p = resolve(cwd, s.filePath)
    const st = await stat(p).catch(() => null)
    if (!st) continue
    if ((s.mtimeMs ?? 0) >= Math.round(st.mtimeMs)) continue
    const content = await readFile(p, 'utf-8').catch(() => null)
    if (content === null) continue
    await upsertFileSnapshot(handle, sessionId, s.filePath, content, st.mtimeMs)
  }
}

export { entriesToChatMessages, getSessionContext, injectSnapshots, messageToChatMessages }
