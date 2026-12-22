import { and, eq, getTableColumns, gt, ilike, isNull, ne, notInArray, or, sql } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { sessionEntries, sessions } from '../db/schema.js'
import type { HookRunner } from '../plugins/types.js'
import type { LastRun, Session, SessionMetadata } from '../shared/types/message.js'
import { isUuid } from '../shared/utils/string.js'
import { getEntries } from './message.js'
import { toEpochMs } from './time.js'

export function rowToSession(row: typeof sessions.$inferSelect): Session {
  return {
    id: row.id,
    title: row.title,
    parentId: row.parentId,
    projectId: row.projectId,
    branchPoint: row.branchPoint,
    metadata: (row.metadata ?? {}) as SessionMetadata,
    agentType: row.agentType ?? null,
    worktreePath: row.worktreePath ?? null,
    source: row.source === 'web' || row.source === 'cli' ? row.source : null,
    deletedAt: row.deletedAt ? toEpochMs(row.deletedAt) : null,
    createdAt: toEpochMs(row.createdAt),
    updatedAt: toEpochMs(row.updatedAt),
  }
}

async function updateSessionMetadata(
  handle: DB,
  id: string,
  mutate: (meta: SessionMetadata) => SessionMetadata | null,
  opts: { bumpUpdatedAt?: boolean } = {},
): Promise<boolean> {
  const MAX_ATTEMPTS = 3
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const [row] = await handle.db
      .select({ metadata: sessions.metadata })
      .from(sessions)
      .where(eq(sessions.id, id))
    if (!row) return false
    const current = (row.metadata ?? {}) as SessionMetadata
    const snapshot = JSON.stringify(current)
    const next = mutate(current)
    if (next === null) return false
    const result = await handle.db
      .update(sessions)
      .set({
        metadata: next,
        ...(opts.bumpUpdatedAt === true ? { updatedAt: new Date() } : {}),
      })
      .where(and(eq(sessions.id, id), sql`${sessions.metadata} = ${snapshot}::jsonb`))
    if ((result.rowCount ?? 0) > 0) return true
  }
  return false
}

async function mutateSessionMetadata(
  handle: DB,
  id: string,
  mutate: (meta: Record<string, unknown>) => void,
): Promise<boolean> {
  try {
    return await updateSessionMetadata(handle, id, (meta) => {
      const rec = meta as Record<string, unknown>
      mutate(rec)
      return rec as SessionMetadata
    })
  } catch {
    return false
  }
}

async function readSessionMetadata(handle: DB, id: string): Promise<{ metadata: unknown } | null> {
  try {
    const [row] = await handle.db
      .select({ metadata: sessions.metadata })
      .from(sessions)
      .where(eq(sessions.id, id))
    return row ?? null
  } catch {
    return null
  }
}

export type SessionPermissionMode = 'auto' | 'default'

function isPermissionMode(v: unknown): v is SessionPermissionMode {
  return v === 'auto' || v === 'default'
}

function sanitizePermissionMetadata(srcMeta: unknown): {
  permissionMode?: SessionPermissionMode
  alwaysAllow?: string[]
} {
  const out: { permissionMode?: SessionPermissionMode; alwaysAllow?: string[] } = {}
  if (!srcMeta || typeof srcMeta !== 'object' || Array.isArray(srcMeta)) return out
  const m = srcMeta as Record<string, unknown>
  if (isPermissionMode(m.permissionMode)) out.permissionMode = m.permissionMode
  if (Array.isArray(m.alwaysAllow)) {
    out.alwaysAllow = m.alwaysAllow.filter((x): x is string => typeof x === 'string')
  }
  return out
}

function escapeLikePattern(text: string): string {
  return text.replace(/[%_\\]/g, '\\$&')
}

async function createSession(
  handle: DB,
  title: string,
  projectId?: string,
  agentType?: string,
  source?: 'web' | 'cli',
  parentId?: string,
  worktreePath?: string,
  metadata?: Record<string, unknown>,
  hooks?: HookRunner,
): Promise<Session> {
  const [row] = await handle.db
    .insert(sessions)
    .values({
      title,
      projectId: projectId ?? null,
      agentType: agentType ?? null,
      source: source ?? null,
      parentId: parentId ?? null,
      worktreePath: worktreePath ?? null,
      ...(metadata ? { metadata } : {}),
    })
    .returning()
  if (!row) throw new Error('Failed to insert session')
  const created = rowToSession(row)
  if (hooks) {
    try {
      await hooks.fireHooks('session:create', { session: created })
    } catch {}
  }
  return created
}

export function webVisibleSessionCondition() {
  return or(
    isNull(sessions.source),
    ne(sessions.source, 'cli'),
    and(
      eq(sessions.source, 'cli'),
      or(isNull(sessions.agentType), notInArray(sessions.agentType, ['print', 'workflow'])),
    ),
  )
}

async function getSession(handle: DB, id: string): Promise<Session | null> {
  const [row] = await handle.db.select().from(sessions).where(eq(sessions.id, id))
  return row ? rowToSession(row) : null
}

async function requireContinuableSession(handle: DB, id: string): Promise<Session> {
  if (!isUuid(id)) throw new Error(`session not found: ${id}`)
  const session = await getSession(handle, id)
  if (!session) throw new Error(`session not found: ${id}`)
  if (session.deletedAt) {
    throw new Error(
      `该会话在回收站中（已删除）。请先在 Web 界面回收站中恢复，` +
        `或停止 serve 后运行 \`c0de sessions restore ${id}\` 恢复，再续接。`,
    )
  }
  return session
}

async function listSessions(handle: DB): Promise<Session[]> {
  const rows = await handle.db
    .select()
    .from(sessions)
    .where(and(isNull(sessions.deletedAt), webVisibleSessionCondition()))
  return rows.map(rowToSession)
}

async function listAllSessions(handle: DB): Promise<Session[]> {
  const rows = await handle.db.select().from(sessions).where(isNull(sessions.deletedAt))
  return rows.map(rowToSession)
}

async function updateSessionTitle(handle: DB, id: string, title: string): Promise<void> {
  await handle.db.update(sessions).set({ title, updatedAt: new Date() }).where(eq(sessions.id, id))
}

async function touchSession(handle: DB, id: string): Promise<void> {
  await handle.db.update(sessions).set({ updatedAt: new Date() }).where(eq(sessions.id, id))
}

async function touchLastOpened(handle: DB, id: string): Promise<void> {
  await updateSessionMetadata(handle, id, (meta) => ({ ...meta, lastOpenedAt: Date.now() }))
}

async function updateSessionLastRun(handle: DB, id: string, lastRun: LastRun): Promise<void> {
  await updateSessionMetadata(handle, id, (meta) => ({ ...meta, lastRun }), {
    bumpUpdatedAt: true,
  })
}

async function markBudgetPause(handle: DB, id: string, reason: string): Promise<void> {
  await updateSessionMetadata(handle, id, (meta) => ({ ...meta, budgetPauseReason: reason }), {
    bumpUpdatedAt: true,
  })
}

async function consumeBudgetPauseMarker(handle: DB, id: string): Promise<string | null> {
  let reason: string | null = null
  await updateSessionMetadata(
    handle,
    id,
    (meta) => {
      if (typeof meta.budgetPauseReason !== 'string') return null
      reason = meta.budgetPauseReason
      const { budgetPauseReason: _omit, ...rest } = meta
      return rest
    },
    { bumpUpdatedAt: true },
  )
  return reason
}

async function listSessionsByProject(handle: DB, projectId: string): Promise<Session[]> {
  const rows = await handle.db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.projectId, projectId),
        isNull(sessions.deletedAt),
        webVisibleSessionCondition(),
      ),
    )
  return rows.map(rowToSession)
}

async function searchSessions(
  handle: DB,
  query: string,
  projectId?: string,
  opts: { includeDeleted?: boolean } = {},
): Promise<Array<{ session: Session; matchedBy: 'title' | 'content' }>> {
  const needle = query.trim()
  if (!needle) return []
  const pattern = `%${escapeLikePattern(needle)}%`

  const baseWhere = and(
    opts.includeDeleted ? gt(sessions.deletedAt, new Date(0)) : isNull(sessions.deletedAt),
    ...(opts.includeDeleted ? [] : [webVisibleSessionCondition()]),
    ...(projectId ? [eq(sessions.projectId, projectId)] : []),
  )

  const byTitle = await handle.db
    .select()
    .from(sessions)
    .where(and(baseWhere, ilike(sessions.title, pattern)))
  const byContent = await handle.db
    .selectDistinctOn([sessions.id], { ...getTableColumns(sessions) })
    .from(sessionEntries)
    .innerJoin(sessions, eq(sessionEntries.sessionId, sessions.id))
    .where(
      and(
        baseWhere,
        eq(sessionEntries.tag, 'message'),
        sql`${sessionEntries.content}::text ILIKE ${pattern}`,
      ),
    )
    .orderBy(sessions.id, sessions.updatedAt)

  const result: Array<{ session: Session; matchedBy: 'title' | 'content' }> = []
  const seen = new Set<string>()
  for (const row of byTitle) {
    const s = rowToSession(row)
    result.push({ session: s, matchedBy: 'title' })
    seen.add(s.id)
  }
  for (const row of byContent) {
    const s = rowToSession(row)
    if (!seen.has(s.id)) {
      result.push({ session: s, matchedBy: 'content' })
      seen.add(s.id)
    }
  }
  return result
}

async function markStaleRuns(handle: DB): Promise<number> {
  const rows = await handle.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(sql`${sessions.metadata}->'lastRun'->>'status' = 'running'`)
  let marked = 0
  for (const row of rows) {
    const updated = await updateSessionMetadata(handle, row.id, (meta) => {
      if (meta.lastRun?.status !== 'running') return null
      return { ...meta, lastRun: { ...meta.lastRun, status: 'interrupted' } }
    })
    if (updated) marked += 1
  }
  return marked
}

async function markUnfinishedTurn(handle: DB, sessionId: string): Promise<void> {
  const [row] = await handle.db
    .select({ metadata: sessions.metadata })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
  if (!row) return
  const meta = (row.metadata ?? {}) as SessionMetadata
  const status = meta.lastRun?.status
  if (status !== 'running' && status !== 'paused') return
  const entries = await getEntries(handle, sessionId)
  let lastUserIdx = -1
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (
      e &&
      !('_tag' in e) &&
      e.role === 'user' &&
      e.content.some((p) => p._tag === 'text' || p._tag === 'image')
    ) {
      lastUserIdx = i
      break
    }
  }
  if (lastUserIdx < 0 || lastUserIdx === entries.length - 1) return
  const sinceId = entries[lastUserIdx]?.id
  const untilId = entries[entries.length - 1]?.id
  if (!sinceId || !untilId) return
  await handle.db
    .update(sessions)
    .set({
      metadata: { ...meta, unfinishedSinceEntryId: sinceId, unfinishedUntilEntryId: untilId },
    })
    .where(eq(sessions.id, sessionId))
}

async function appendPendingSubagentNotice(
  handle: DB,
  sessionId: string,
  text: string,
): Promise<boolean> {
  return updateSessionMetadata(handle, sessionId, (meta) => ({
    ...meta,
    pendingSubagentNotices: [...(meta.pendingSubagentNotices ?? []), text],
  }))
}

async function takePendingSubagentNotices(handle: DB, sessionId: string): Promise<string[]> {
  let taken: string[] = []
  await updateSessionMetadata(handle, sessionId, (meta) => {
    const list = Array.isArray(meta.pendingSubagentNotices) ? meta.pendingSubagentNotices : []
    if (list.length === 0) return null
    taken = list
    const next = { ...meta }
    delete next.pendingSubagentNotices
    return next
  })
  return taken
}

export {
  appendPendingSubagentNotice,
  consumeBudgetPauseMarker,
  createSession,
  escapeLikePattern,
  getSession,
  isPermissionMode,
  listAllSessions,
  listSessions,
  listSessionsByProject,
  markBudgetPause,
  markStaleRuns,
  markUnfinishedTurn,
  mutateSessionMetadata,
  readSessionMetadata,
  requireContinuableSession,
  sanitizePermissionMetadata,
  searchSessions,
  takePendingSubagentNotices,
  touchLastOpened,
  touchSession,
  updateSessionLastRun,
  updateSessionMetadata,
  updateSessionTitle,
}
