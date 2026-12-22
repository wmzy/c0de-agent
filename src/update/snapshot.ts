import { eq } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { sessionEntries, sessions } from '../db/schema.js'
import { toEpochMs } from '../session/time.js'

type SerializedSession = {
  id: string
  title: string
  parentId: string | null
  projectId: string | null
  branchPoint: number | null
  metadata: unknown
  agentType: string | null
  worktreePath: string | null
  source: string | null
  deletedAt: number | null
  deletedBatchId: string | null
  createdAt: number
  updatedAt: number
}

type SerializedEntry = {
  id: string
  sessionId: string
  tag: string
  role: string | null
  content: unknown
  toolName: string | null
  tokenCount: number
  createdAt: number
}

type SerializedTerminal = {
  id: string
  shell: string
  cwd: string
  title: string
  projectId?: string
  command?: string
}

type SessionSnapshot = {
  version: string
  sessions: SerializedSession[]
  entries: SerializedEntry[]
  config: unknown
  timestamp: number
  terminals?: SerializedTerminal[]
}

const CURRENT_SNAPSHOT_VERSION = '0.1.0'

function toSerializedSession(row: typeof sessions.$inferSelect): SerializedSession {
  return {
    id: row.id,
    title: row.title,
    parentId: row.parentId,
    projectId: row.projectId,
    branchPoint: row.branchPoint,
    metadata: row.metadata,
    agentType: row.agentType,
    worktreePath: row.worktreePath,
    source: row.source,
    deletedAt: row.deletedAt ? toEpochMs(row.deletedAt) : null,
    deletedBatchId: row.deletedBatchId ?? null,
    createdAt: toEpochMs(row.createdAt),
    updatedAt: toEpochMs(row.updatedAt),
  }
}

function toSerializedEntry(row: typeof sessionEntries.$inferSelect): SerializedEntry {
  return {
    id: row.id,
    sessionId: row.sessionId,
    tag: row.tag,
    role: row.role,
    content: row.content,
    toolName: row.toolName,
    tokenCount: row.tokenCount ?? 0,
    createdAt: toEpochMs(row.createdAt),
  }
}

async function serializeSessions(
  handle: DB,
  config?: unknown,
  terminals?: SerializedTerminal[],
): Promise<SessionSnapshot> {
  const [sRows, eRows] = await Promise.all([
    handle.db.select().from(sessions),
    handle.db.select().from(sessionEntries),
  ])
  return {
    version: CURRENT_SNAPSHOT_VERSION,
    sessions: sRows.map(toSerializedSession),
    entries: eRows.map(toSerializedEntry),
    config: config ?? null,
    timestamp: Date.now(),
    ...(terminals && terminals.length > 0 ? { terminals } : {}),
  }
}

async function restoreSessions(handle: DB, snapshot: SessionSnapshot): Promise<void> {
  for (const s of snapshot.sessions) {
    await handle.db
      .insert(sessions)
      .values({
        id: s.id,
        title: s.title,
        parentId: null,
        projectId: s.projectId,
        branchPoint: s.branchPoint,
        metadata: s.metadata as Record<string, unknown>,
        agentType: s.agentType,
        worktreePath: s.worktreePath,
        source: s.source,
        deletedAt: s.deletedAt != null ? new Date(s.deletedAt) : null,
        deletedBatchId: s.deletedBatchId ?? null,
        createdAt: new Date(s.createdAt),
        updatedAt: new Date(s.updatedAt),
      })
      .onConflictDoNothing()
  }
  for (const s of snapshot.sessions) {
    if (s.parentId === null) continue
    await handle.db.update(sessions).set({ parentId: s.parentId }).where(eq(sessions.id, s.id))
  }
  for (const e of snapshot.entries) {
    await handle.db
      .insert(sessionEntries)
      .values({
        id: e.id,
        sessionId: e.sessionId,
        tag: e.tag,
        role: e.role,
        content: e.content as Record<string, unknown>,
        toolName: e.toolName,
        tokenCount: e.tokenCount,
        createdAt: new Date(e.createdAt),
      })
      .onConflictDoNothing()
  }
}

export type { SerializedEntry, SerializedSession, SerializedTerminal, SessionSnapshot }
export { restoreSessions, serializeSessions }
