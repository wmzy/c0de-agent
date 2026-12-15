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

/**
 * 按 MessageContent 判别字段校验分片形状——jsonb 读取（decodeContent）与导入
 * （import.ts sanitizeContent）共用的单一口径。此前两处都只校验 `_tag` 是字符串：
 * `{_tag:'text', text:123}` 这类类型违规分片原样放行，后续续聊在
 * estimateTokens(123) 处 TypeError（历史会话每次对话都 500），token/protocol 层
 * 被迫对缺字段形状逐个打补丁。结构违规的分片整体丢弃（宁少勿坏）。
 */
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
      // 未知分片类型：丢弃（宁少勿坏）
      return false
  }
}

/**
 * 宽松内容解码：jsonb 行可能因旧版本/导入/手工改库而形状漂移。此前直接
 * `as MessageContent[]`，畸形内容会在渲染/序列化/压缩里以不可预期的方式炸掉
 * 整个会话（且每次加载都重演）。这里按 isWellFormedPart 校验分片形状：非法
 * 部分丢弃；整段非法时降级为一段说明文本，保证会话仍可打开与恢复，而不是 500。
 */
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

/** Convert a message-tagged row to a Message. */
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

/** 宽松标量解码（见 decodeContent）：非字符串 → 空串，非字符串数组 → 空数组。 */
function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** Convert any row to a SessionEntry (dispatch on tag). */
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
      // Fallback: treat unknown tags as messages
      return rowToMessage(row)
  }
}

/** 会话内单调递增的条目时间戳（逻辑时钟）。
 *
 *  createdAt 是会话内唯一的顺序判定键（getMessages/getEntries/压缩摘要定位/
 * 工具对相邻性都按它排序），因此必须**严格递增**——并列时间戳会让顺序退化成
 * 物理行序，任何「删除+重插」都会把条目挪到时间线末尾。
 * 会话内已有条目的时间戳可能晚于当前时刻（跨机导入、时钟偏移、快照恢复），
 * 此时直接用 now() 会让新条目排到已有条目之前，故取 max(now, 会话内最大 + 1ms)。 */
async function nextEntryTimestamp(handle: DB, sessionId: string): Promise<Date> {
  const [row] = await handle.db
    .select({ latest: max(sessionEntries.createdAt) })
    .from(sessionEntries)
    .where(eq(sessionEntries.sessionId, sessionId))
  const latestMs = row?.latest ? toEpochMs(row.latest) : 0
  return new Date(Math.max(Date.now(), latestMs + 1))
}

/** 摘要条目（compaction/squash）的时间戳：定位在首个被压缩消息处。
 *  并列时间戳（fork 复制、跨机导入的历史数据）下必须再早 1ms——否则摘要落到
 *  保留尾部之后，压缩语义反转（模型先看近期消息、再看「已压缩的历史」）。 */
function summaryEntryTimestamp(firstCompacted?: Message, firstKept?: Message): Date {
  if (!firstCompacted) return new Date()
  const base = firstCompacted.createdAt
  if (firstKept === undefined || firstKept.createdAt > base) return new Date(base)
  return new Date(firstKept.createdAt - 1)
}

/** 后台任务完成/失败通知的合成消息文本（事实 wire 格式，消息渲染/解析按此消费）。
 *  core/loop/subagent.ts 的后台任务完成通知与 session/jobs.ts 的死任务通知
 *  共用本实现，保证两处 `<task …>` XML 信封字节级一致。 */
function buildTaskNotification(
  taskId: string,
  result: { ok: true; output: string } | { ok: false; error: string },
): string {
  const tag = result.ok ? 'task_result' : 'task_error'
  const payload = result.ok ? result.output : result.error
  return `<task id="${taskId}" state="${result.ok ? 'completed' : 'failed'}">\n<${tag}>\n${payload}\n</${tag}>\n</task>`
}

/** Append a message to a session. Returns the stored Message with generated id/timestamp. */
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

/** Get messages for a session (tag='message' only), ordered chronologically. */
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

/**
 * 会话 steering 条目映射为 Message 形态（role='user'，内容为 steering part）。
 * 时间线渲染与消息合并使用（P0：追加指令持久化后的展示路径）；
 * 不并入 getMessages——compaction/shake/export 等仅处理真实消息的消费者不受影响。
 */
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

/** Count messages in a session. */
async function getMessageCount(handle: DB, sessionId: string): Promise<number> {
  const [result] = await handle.db
    .select({ value: count() })
    .from(sessionEntries)
    .where(and(eq(sessionEntries.sessionId, sessionId), eq(sessionEntries.tag, 'message')))
  return result?.value ?? 0
}

/** Low-level: get ALL entries (messages + special) in chronological order. */
async function getEntries(handle: DB, sessionId: string): Promise<SessionEntry[]> {
  const rows = await handle.db
    .select()
    .from(sessionEntries)
    .where(eq(sessionEntries.sessionId, sessionId))
    .orderBy(asc(sessionEntries.createdAt))
  return rows.map(rowToEntry)
}

/** Low-level: delete entries by id. */
async function deleteEntriesByIds(handle: DB, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  await handle.db.delete(sessionEntries).where(inArray(sessionEntries.id, ids))
}

/** Low-level: insert a raw entry row (for compaction/squash/branch_summary/steering).
 *  未显式给 createdAt 时取会话内单调递增时间戳（追加语义：排在全部已有条目之后）。 */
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

/** 就地改写条目内容（shake 替换区域用）。
 *  刻意不走「删除 + 重插」：重插的行落到物理末尾，并列时间戳的会话里会把
 *  被改写消息挪到时间线最后——内容替换不应改变条目位置。 */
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
