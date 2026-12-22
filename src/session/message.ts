import { and, asc, count, eq, inArray, max } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { sessionEntries } from '../db/schema.js'
import { generateId } from '../shared/index.js'
import type { MessageRole } from '../shared/types/base.js'
import type { Message, MessageContent } from '../shared/types/message.js'
import { touchSession } from './session.js'
import { toEpochMs } from './time.js'
import { estimateMessageTokens } from './token.js'
import type { MessageInput, SessionEntry } from './types.js'

const VALID_ROLES = new Set<string>(['user', 'assistant', 'system', 'tool'])

export function isWellFormedPart(p: Record<string, unknown>): boolean {
  switch (p._tag) {
    case 'text':
    case 'thinking':
    case 'steering':
      return typeof p.text === 'string'
    case 'tool_call':
      return (
        typeof p.id === 'string' &&
        typeof p.tool === 'string' &&
        (p.input === undefined ||
          (typeof p.input === 'object' && p.input !== null && !Array.isArray(p.input)))
      )
    case 'tool_result':
      return (
        typeof p.id === 'string' &&
        typeof p.tool === 'string' &&
        typeof p.output === 'object' &&
        p.output !== null &&
        !Array.isArray(p.output)
      )
    case 'image':
      return typeof p.mediaType === 'string' && typeof p.data === 'string'
    default:
      return false
  }
}

function decodeContent(raw: unknown): MessageContent[] {
  if (!Array.isArray(raw)) return [{ _tag: 'text', text: '[malformed message content omitted]' }]
  const parts: MessageContent[] = []
  for (const p of raw) {
    if (p === null || typeof p !== 'object' || Array.isArray(p)) continue
    if (isWellFormedPart(p as Record<string, unknown>)) parts.push(p as MessageContent)
  }
  if (parts.length === 0) {
    return [{ _tag: 'text', text: '[malformed message content omitted]' }]
  }
  return parts
}

function rowToMessage(row: typeof sessionEntries.$inferSelect): Message {
  const role =
    typeof row.role === 'string' && VALID_ROLES.has(row.role)
      ? (row.role as MessageRole)
      : 'assistant'
  return {
    id: row.id,
    sessionId: row.sessionId,
    role,
    content: decodeContent(row.content),
    tokenCount: row.tokenCount ?? 0,
    createdAt: toEpochMs(row.createdAt),
  }
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function rowToEntry(row: typeof sessionEntries.$inferSelect): SessionEntry {
  if (row.tag === 'message') {
    return rowToMessage(row)
  }
  const content = row.content as Record<string, unknown>
  const createdAt = toEpochMs(row.createdAt)
  switch (row.tag) {
    case 'compaction':
      return {
        _tag: 'compaction',
        id: row.id,
        sessionId: row.sessionId,
        summary: str(content.summary),
        originalEntryIds: strArray(content.originalEntryIds),
        archiveId: str(content.archiveId),
        tokenCount: row.tokenCount ?? 0,
        createdAt,
      }
    case 'squash':
      return {
        _tag: 'squash',
        id: row.id,
        sessionId: row.sessionId,
        summary: str(content.summary),
        squashedEntryIds: strArray(content.squashedEntryIds),
        archiveId: str(content.archiveId),
        tokenCount: row.tokenCount ?? 0,
        createdAt,
      }
    case 'branch_summary':
      return {
        _tag: 'branch_summary',
        id: row.id,
        sessionId: row.sessionId,
        summary: str(content.summary),
        sourceSessionId: str(content.sourceSessionId),
        createdAt,
      }
    case 'steering':
      return {
        _tag: 'steering',
        id: row.id,
        sessionId: row.sessionId,
        content: str(content.text),
        createdAt,
      }
    default:
      return rowToMessage(row)
  }
}

async function nextEntryTimestamp(handle: DB, sessionId: string): Promise<Date> {
  const [row] = await handle.db
    .select({ latest: max(sessionEntries.createdAt) })
    .from(sessionEntries)
    .where(eq(sessionEntries.sessionId, sessionId))
  const latestMs = row?.latest ? toEpochMs(row.latest) : 0
  return new Date(Math.max(Date.now(), latestMs + 1))
}

function summaryEntryTimestamp(firstCompacted?: Message, firstKept?: Message): Date {
  if (!firstCompacted) return new Date()
  const base = firstCompacted.createdAt
  if (firstKept === undefined || firstKept.createdAt > base) return new Date(base)
  return new Date(firstKept.createdAt - 1)
}

function buildTaskNotification(
  taskId: string,
  result: { ok: true; output: string } | { ok: false; error: string },
): string {
  const tag = result.ok ? 'task_result' : 'task_error'
  const payload = result.ok ? result.output : result.error
  return `<task id="${taskId}" state="${result.ok ? 'completed' : 'failed'}">\n<${tag}>\n${payload}\n</${tag}>\n</task>`
}

async function appendMessage(handle: DB, sessionId: string, input: MessageInput): Promise<Message> {
  const tokenCount = input.tokenCount ?? estimateMessageTokens(input.content)
  const [row] = await handle.db
    .insert(sessionEntries)
    .values({
      id: generateId(),
      sessionId,
      tag: 'message',
      role: input.role,
      content: input.content,
      tokenCount,
      createdAt: await nextEntryTimestamp(handle, sessionId),
    })
    .returning()
  await touchSession(handle, sessionId)
  if (!row) throw new Error('Failed to insert message')
  return rowToMessage(row)
}

async function getMessages(
  handle: DB,
  sessionId: string,
  opts?: { limit?: number; offset?: number },
): Promise<Message[]> {
  const rows = await handle.db
    .select()
    .from(sessionEntries)
    .where(and(eq(sessionEntries.sessionId, sessionId), eq(sessionEntries.tag, 'message')))
    .orderBy(asc(sessionEntries.createdAt))
    .limit(opts?.limit ?? 100_000)
    .offset(opts?.offset ?? 0)
  return rows.map(rowToMessage)
}

async function getSteeringAsMessages(handle: DB, sessionId: string): Promise<Message[]> {
  const rows = await handle.db
    .select()
    .from(sessionEntries)
    .where(and(eq(sessionEntries.sessionId, sessionId), eq(sessionEntries.tag, 'steering')))
    .orderBy(asc(sessionEntries.createdAt))
  return rows.map((row) => ({
    id: row.id,
    sessionId: row.sessionId,
    role: 'user' as const,
    content: [{ _tag: 'steering' as const, text: (row.content as { text?: string }).text ?? '' }],
    tokenCount: row.tokenCount ?? 0,
    createdAt: toEpochMs(row.createdAt),
  }))
}

async function getMessageCount(handle: DB, sessionId: string): Promise<number> {
  const [result] = await handle.db
    .select({ value: count() })
    .from(sessionEntries)
    .where(and(eq(sessionEntries.sessionId, sessionId), eq(sessionEntries.tag, 'message')))
  return result?.value ?? 0
}

async function getEntries(handle: DB, sessionId: string): Promise<SessionEntry[]> {
  const rows = await handle.db
    .select()
    .from(sessionEntries)
    .where(eq(sessionEntries.sessionId, sessionId))
    .orderBy(asc(sessionEntries.createdAt))
  return rows.map(rowToEntry)
}

async function deleteEntriesByIds(handle: DB, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  await handle.db.delete(sessionEntries).where(inArray(sessionEntries.id, ids))
}

async function insertEntry(
  handle: DB,
  values: typeof sessionEntries.$inferInsert,
): Promise<typeof sessionEntries.$inferSelect> {
  const rowValues =
    values.createdAt === undefined
      ? { ...values, createdAt: await nextEntryTimestamp(handle, values.sessionId) }
      : values
  const [row] = await handle.db.insert(sessionEntries).values(rowValues).returning()
  if (!row) throw new Error('Failed to insert entry')
  return row
}

async function updateEntryContent(
  handle: DB,
  id: string,
  content: MessageContent[],
  tokenCount: number,
): Promise<void> {
  await handle.db
    .update(sessionEntries)
    .set({ content, tokenCount })
    .where(eq(sessionEntries.id, id))
}

export {
  appendMessage,
  buildTaskNotification,
  deleteEntriesByIds,
  getEntries,
  getMessageCount,
  getMessages,
  getSteeringAsMessages,
  insertEntry,
  summaryEntryTimestamp,
  updateEntryContent,
}
