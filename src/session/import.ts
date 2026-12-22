import { eq } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { compactionArchives, sessionEntries, sessions } from '../db/schema.js'
import { generateId } from '../shared/index.js'
import type { MessageRole } from '../shared/types/base.js'
import type { MessageContent } from '../shared/types/message.js'
import { isWellFormedPart } from './message.js'
import { createSession } from './session.js'

type ImportMessage = {
  id?: string
  role?: string
  content?: unknown
  tokenCount?: number
  createdAt?: number | string
}

type ImportArchive = {
  id?: string
  compactionId?: string
  archiveType?: string
  originalEntries?: unknown
  fileSnapshots?: unknown
  summary?: string
  tokenCount?: number
  searchableText?: string
  createdAt?: number | string
}

const VALID_ROLES: ReadonlySet<string> = new Set<MessageRole>([
  'user',
  'assistant',
  'system',
  'tool',
])

export function parseTimestampMs(value: number | string | undefined): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string') {
    const t = Date.parse(value)
    return Number.isNaN(t) ? null : t
  }
  return null
}

function toDate(value: number | string | undefined): Date {
  const ms = parseTimestampMs(value)
  return new Date(ms ?? Date.now())
}

function sanitizeContent(content: unknown): MessageContent[] {
  if (Array.isArray(content)) {
    return content.filter(
      (p): p is MessageContent =>
        p !== null &&
        typeof p === 'object' &&
        !Array.isArray(p) &&
        isWellFormedPart(p as Record<string, unknown>),
    )
  }
  if (typeof content === 'string' && content.length > 0) {
    return [{ _tag: 'text', text: content }]
  }
  return []
}

async function importSessionData(
  handle: DB,
  opts: {
    title: string
    projectId?: string
    messages: ImportMessage[]
    archives: ImportArchive[]
    metadata?: Record<string, unknown>
  },
): Promise<{ sessionId: string; messageCount: number; archiveCount: number }> {
  const session = await createSession(handle, opts.title, opts.projectId, undefined, 'web')
  return handle.db.transaction(async (tx) => {
    if (opts.metadata && Object.keys(opts.metadata).length > 0) {
      await tx.update(sessions).set({ metadata: opts.metadata }).where(eq(sessions.id, session.id))
    }
    let messageCount = 0
    let lastTs = 0
    for (const m of opts.messages) {
      const role = m.role
      if (typeof role !== 'string' || !VALID_ROLES.has(role)) continue
      const createdAt = new Date(Math.max(toDate(m.createdAt).getTime(), lastTs + 1))
      lastTs = createdAt.getTime()
      await tx.insert(sessionEntries).values({
        id: generateId(),
        sessionId: session.id,
        tag: 'message',
        role,
        content: sanitizeContent(m.content),
        tokenCount:
          typeof m.tokenCount === 'number' && Number.isFinite(m.tokenCount) ? m.tokenCount : 0,
        createdAt,
      })
      messageCount += 1
    }
    let archiveCount = 0
    for (const a of opts.archives) {
      await tx.insert(compactionArchives).values({
        id: generateId(),
        sessionId: session.id,
        compactionId:
          typeof a.compactionId === 'string' && a.compactionId.length > 0
            ? a.compactionId
            : generateId(),
        archiveType: typeof a.archiveType === 'string' ? a.archiveType : 'compaction',
        originalEntries: Array.isArray(a.originalEntries) ? a.originalEntries : [],
        fileSnapshots: Array.isArray(a.fileSnapshots) ? a.fileSnapshots : [],
        summary: typeof a.summary === 'string' ? a.summary : '',
        tokenCount:
          typeof a.tokenCount === 'number' && Number.isFinite(a.tokenCount) ? a.tokenCount : null,
        searchableText: typeof a.searchableText === 'string' ? a.searchableText : null,
        createdAt: toDate(a.createdAt),
      })
      archiveCount += 1
    }
    return { sessionId: session.id, messageCount, archiveCount }
  })
}

export type { ImportArchive, ImportMessage }
export { importSessionData }
