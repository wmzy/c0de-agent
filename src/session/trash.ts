import { existsSync } from 'node:fs'
import { and, eq, gt, inArray, isNull, lt, notExists, or, type SQL, sql } from 'drizzle-orm'
import { alias, type PgUpdateSetSource } from 'drizzle-orm/pg-core'
import type { DB } from '../db/client.js'
import { sessionEntries, sessions } from '../db/schema.js'
import { fromDirectory, getProject, type Project } from '../project/project.js'
import { generateId } from '../shared/index.js'
import type { Session, SessionMetadata } from '../shared/types/message.js'
import { rowToSession, updateSessionMetadata } from './session.js'

const softDeleted = () => gt(sessions.deletedAt, new Date(0))

async function listDeletedSessions(handle: DB, projectId?: string): Promise<Session[]> {
  const rows = await handle.db
    .select()
    .from(sessions)
    .where(projectId ? and(softDeleted(), eq(sessions.projectId, projectId)) : softDeleted())
  return rows.map(rowToSession)
}

async function listOrphanDeletedSessions(handle: DB): Promise<Session[]> {
  const rows = await handle.db
    .select()
    .from(sessions)
    .where(and(softDeleted(), isNull(sessions.projectId)))
  return rows.map(rowToSession)
}

async function touchTrashSeen(
  handle: DB,
  scope: { projectId?: string; orphan?: boolean } = {},
): Promise<number> {
  const conds: SQL[] = [softDeleted()]
  if (scope.orphan) conds.push(isNull(sessions.projectId))
  else if (scope.projectId) conds.push(eq(sessions.projectId, scope.projectId))
  const rows = await handle.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(...conds))
  const now = Date.now()
  let touched = 0
  for (const row of rows) {
    const changed = await updateSessionMetadata(handle, row.id, (meta) =>
      typeof meta.trashSeenAt === 'number' ? null : { ...meta, trashSeenAt: now },
    )
    if (changed) touched += 1
  }
  return touched
}

async function softDeleteSession(handle: DB, id: string): Promise<boolean> {
  const [row] = await handle.db
    .select({ id: sessions.id, deletedAt: sessions.deletedAt, metadata: sessions.metadata })
    .from(sessions)
    .where(eq(sessions.id, id))
  if (!row || row.deletedAt) return false
  const ids = new Set<string>([id])
  const metas = new Map<string, unknown>([[id, row.metadata]])
  let frontier = [id]
  while (frontier.length > 0) {
    const children = await handle.db
      .select({ id: sessions.id, metadata: sessions.metadata })
      .from(sessions)
      .where(and(isNull(sessions.deletedAt), inArray(sessions.parentId, frontier)))
    frontier = children.map((r) => r.id).filter((cid) => !ids.has(cid))
    for (const r of children) {
      ids.add(r.id)
      metas.set(r.id, r.metadata)
    }
  }
  const now = new Date()
  const batchId = generateId()
  await softDeleteSessionRows(
    handle.db,
    [...ids].map((sid) => ({ id: sid, metadata: metas.get(sid) })),
    { deletedAt: now, deletedBatchId: batchId },
  )
  return true
}

function clearTrashMarks(meta: SessionMetadata): SessionMetadata {
  if (typeof meta.trashSeenAt !== 'number' && typeof meta.purgePendingAt !== 'number') return meta
  const { trashSeenAt: _seen, purgePendingAt: _purge, ...rest } = meta
  return rest
}

type SessionSoftDeleteSet = PgUpdateSetSource<typeof sessions> & {
  deletedAt: Date
  deletedBatchId: string
}

async function softDeleteSessionRows(
  db: DB['db'],
  rows: ReadonlyArray<{ id: string; metadata: unknown }>,
  baseSet: SessionSoftDeleteSet,
): Promise<number> {
  const plainIds: string[] = []
  const markedRows: Array<{ id: string; meta: SessionMetadata }> = []
  for (const { id, metadata } of rows) {
    const raw = (metadata ?? {}) as SessionMetadata
    const cleaned = clearTrashMarks(raw)
    if (cleaned === raw) plainIds.push(id)
    else markedRows.push({ id, meta: cleaned })
  }
  let count = 0
  if (plainIds.length > 0) {
    const updated = await db
      .update(sessions)
      .set(baseSet)
      .where(inArray(sessions.id, plainIds))
      .returning({ id: sessions.id })
    count += updated.length
  }
  for (const { id, meta } of markedRows) {
    const updated = await db
      .update(sessions)
      .set({ ...baseSet, metadata: meta })
      .where(eq(sessions.id, id))
      .returning({ id: sessions.id })
    count += updated.length
  }
  return count
}

async function rebindSession(
  handle: DB,
  id: string,
  project: { id: string; worktree: string },
): Promise<boolean> {
  const [row] = await handle.db.select().from(sessions).where(eq(sessions.id, id))
  if (!row) return false
  await handle.db
    .update(sessions)
    .set({ projectId: project.id, worktreePath: project.worktree })
    .where(eq(sessions.id, id))
  return true
}

async function rebindUnboundSessions(
  handle: DB,
  ids: Iterable<string>,
  project: { id: string; worktree: string },
): Promise<string[]> {
  const adopted: string[] = []
  for (const sid of ids) {
    const [row] = await handle.db
      .select({ projectId: sessions.projectId })
      .from(sessions)
      .where(eq(sessions.id, sid))
    if (!row || row.projectId) continue
    if (await rebindSession(handle, sid, project)) adopted.push(sid)
  }
  return adopted
}

export type RestoreResult = {
  restored: boolean
  restoredAncestorCount: number
  crossedBatchAncestor: boolean
  leftBehindDescendantCount: number
  restoredIds: string[]
}

async function restoreSessionCore(
  handle: DB,
  id: string,
  opts: { includeDescendants?: boolean } = {},
): Promise<RestoreResult> {
  const includeDescendants = opts.includeDescendants !== false
  const [row] = await handle.db.select().from(sessions).where(eq(sessions.id, id))
  if (!row?.deletedAt)
    return {
      restored: false,
      restoredAncestorCount: 0,
      crossedBatchAncestor: false,
      leftBehindDescendantCount: 0,
      restoredIds: [],
    }
  const targetBatch = row.deletedBatchId
  const ids = new Set<string>([id])
  let leftBehindDescendantCount = 0
  if (includeDescendants) {
    const descendants = new Map<string, { parentId: string | null; batch: string | null }>()
    let frontier = [id]
    while (frontier.length > 0) {
      const children = await handle.db
        .select({
          id: sessions.id,
          parentId: sessions.parentId,
          deletedBatchId: sessions.deletedBatchId,
        })
        .from(sessions)
        .where(and(softDeleted(), inArray(sessions.parentId, frontier)))
      frontier = []
      for (const ch of children) {
        if (descendants.has(ch.id)) continue
        descendants.set(ch.id, { parentId: ch.parentId, batch: ch.deletedBatchId })
        frontier.push(ch.id)
      }
    }
    const childrenByParent = new Map<string, string[]>()
    for (const [cid, info] of descendants) {
      if (!info.parentId) continue
      const list = childrenByParent.get(info.parentId)
      if (list) list.push(cid)
      else childrenByParent.set(info.parentId, [cid])
    }
    const queue = [id]
    while (queue.length > 0) {
      const pid = queue.pop()
      if (pid === undefined) break
      for (const cid of childrenByParent.get(pid) ?? []) {
        if (ids.has(cid)) continue
        if ((descendants.get(cid)?.batch ?? null) === targetBatch) {
          ids.add(cid)
          queue.push(cid)
        }
      }
    }
    for (const cid of descendants.keys()) {
      if (!ids.has(cid)) leftBehindDescendantCount += 1
    }
  }
  let restoredAncestorCount = 0
  let crossedBatchAncestor = false
  let parentId = row.parentId
  const visitedAncestors = new Set<string>([id])
  while (parentId) {
    if (visitedAncestors.has(parentId)) break
    visitedAncestors.add(parentId)
    const [parent] = await handle.db.select().from(sessions).where(eq(sessions.id, parentId))
    if (!parent) break
    if (parent.deletedAt && !ids.has(parent.id)) {
      ids.add(parent.id)
      restoredAncestorCount += 1
      if (parent.deletedBatchId !== targetBatch) crossedBatchAncestor = true
    }
    parentId = parent.parentId
  }
  await handle.db
    .update(sessions)
    .set({ deletedAt: null, deletedBatchId: null })
    .where(inArray(sessions.id, Array.from(ids)))
  return {
    restored: true,
    restoredAncestorCount,
    crossedBatchAncestor,
    leftBehindDescendantCount,
    restoredIds: [...ids],
  }
}

export type RestoreOwnershipOutcome =
  | { status: 'rebuilt'; project: Project; adoptedCount: number }
  | { status: 'assigned'; project: Project; adoptedCount: number }
  | { status: 'owned'; project: Project | null; adoptedCount: number }
  | { status: 'unowned'; reason: 'missing-directory' | 'no-candidate'; adoptedCount: 0 }
  | { status: 'unowned'; reason: 'rebuild-failed'; error: unknown; adoptedCount: 0 }
  | { status: 'no-session'; adoptedCount: 0 }

async function resolveRestoreOwnership(
  db: DB,
  restoredIds: readonly string[],
  session: Session | null,
  opts: {
    explicitProjectPath?: string
    fallbackProjectId?: string
    skipRebuild?: boolean
  } = {},
): Promise<RestoreOwnershipOutcome> {
  if (!session) return { status: 'no-session', adoptedCount: 0 }
  if (session.projectId) {
    const project = await getProject(db, session.projectId)
    if (!project) return { status: 'owned', project: null, adoptedCount: 0 }
    const adoptedCount = (await rebindUnboundSessions(db, restoredIds, project)).length
    return { status: 'owned', project, adoptedCount }
  }
  let unowned: Extract<RestoreOwnershipOutcome, { status: 'unowned' }> | null = null
  if (session.worktreePath || opts.explicitProjectPath) {
    const rebuildPath = opts.skipRebuild
      ? null
      : (opts.explicitProjectPath ?? session.worktreePath ?? null)
    if (rebuildPath && existsSync(rebuildPath)) {
      try {
        const project = await fromDirectory(db, rebuildPath)
        await rebindSession(db, session.id, project)
        const adoptedCount = (await rebindUnboundSessions(db, restoredIds, project)).length
        return { status: 'rebuilt', project, adoptedCount }
      } catch (error) {
        unowned = { status: 'unowned', reason: 'rebuild-failed', error, adoptedCount: 0 }
      }
    } else if (opts.explicitProjectPath) {
      unowned = {
        status: 'unowned',
        reason: 'rebuild-failed',
        error: new Error(`项目目录不存在：${opts.explicitProjectPath}`),
        adoptedCount: 0,
      }
    } else {
      unowned = { status: 'unowned', reason: 'missing-directory', adoptedCount: 0 }
    }
  } else {
    unowned = { status: 'unowned', reason: 'no-candidate', adoptedCount: 0 }
  }
  if (opts.fallbackProjectId) {
    const project = await getProject(db, opts.fallbackProjectId)
    if (project) {
      await rebindSession(db, session.id, project)
      const adoptedCount = (await rebindUnboundSessions(db, restoredIds, project)).length
      return { status: 'assigned', project, adoptedCount }
    }
  }
  return unowned
}

export const TRASH_RETENTION_MS = 60 * 24 * 60 * 60 * 1000

export const TRASH_ABSOLUTE_MAX_MS = 365 * 24 * 60 * 60 * 1000

export const TRASH_PURGE_GRACE_MS = 7 * 24 * 60 * 60 * 1000

export type TrashPurgeResult = { marked: number; deleted: number }

async function purgeDeletedSessions(
  handle: DB,
  retentionMs = TRASH_RETENTION_MS,
  graceMs = TRASH_PURGE_GRACE_MS,
): Promise<TrashPurgeResult> {
  const retentionCutoff = Date.now() - retentionMs
  const graceCutoff = Date.now() - graceMs
  const absoluteCutoff = Date.now() - TRASH_ABSOLUTE_MAX_MS
  const rows = await handle.db
    .select({
      id: sessions.id,
      deletedAt: sessions.deletedAt,
      metadata: sessions.metadata,
    })
    .from(sessions)
    .where(softDeleted())

  let marked = 0
  for (const r of rows) {
    if (!r.deletedAt) continue
    const deletedMs = r.deletedAt.getTime()
    const changed = await updateSessionMetadata(handle, r.id, (meta) => {
      const seen = meta.trashSeenAt
      const seenExpired = typeof seen === 'number' && seen > deletedMs && seen < retentionCutoff
      const absoluteExpired = deletedMs < absoluteCutoff
      if (!seenExpired && !absoluteExpired) return null
      if (typeof meta.purgePendingAt === 'number') return null
      return { ...meta, purgePendingAt: Date.now() }
    })
    if (changed) marked += 1
  }

  const pending = rows.filter((r) => {
    if (!r.deletedAt) return false
    const meta = (r.metadata ?? {}) as SessionMetadata
    const p = meta.purgePendingAt
    return typeof p === 'number' && p < graceCutoff
  })
  if (pending.length === 0) return { marked, deleted: 0 }
  const deleted = await deleteSessionSubtrees(
    handle,
    pending.map((r) => r.id),
  )
  return { marked, deleted }
}

const EMPTY_SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

function emptySessionConditions(handle: DB): SQL[] {
  const children = alias(sessions, 'empty_children')
  return [
    notExists(
      handle.db
        .select({ one: sql`1` })
        .from(sessionEntries)
        .where(eq(sessionEntries.sessionId, sessions.id)),
    ),
    notExists(
      handle.db.select({ one: sql`1` }).from(children).where(eq(children.parentId, sessions.id)),
    ),
  ]
}

async function purgeEmptySessions(
  handle: DB,
  retentionMs = EMPTY_SESSION_RETENTION_MS,
): Promise<number> {
  const cutoff = new Date(Date.now() - retentionMs)
  const result = await handle.db
    .delete(sessions)
    .where(
      and(
        lt(sessions.createdAt, cutoff),
        isNull(sessions.deletedAt),
        or(isNull(sessions.source), eq(sessions.source, 'web')),
        ...emptySessionConditions(handle),
      ),
    )
    .returning({ id: sessions.id })
  return result.length
}

async function purgeEmptySession(handle: DB, id: string): Promise<boolean> {
  const result = await handle.db
    .delete(sessions)
    .where(and(eq(sessions.id, id), isNull(sessions.deletedAt), ...emptySessionConditions(handle)))
    .returning({ id: sessions.id })
  return result.length > 0
}

async function deleteSessionSubtrees(handle: DB, rootIds: string[]): Promise<number> {
  if (rootIds.length === 0) return 0
  const all = await handle.db
    .select({ id: sessions.id, parentId: sessions.parentId })
    .from(sessions)
  const exists = new Set<string>()
  const parentOf = new Map<string, string | null>()
  const childrenOf = new Map<string, string[]>()
  for (const r of all) {
    exists.add(r.id)
    parentOf.set(r.id, r.parentId)
    if (r.parentId) {
      const list = childrenOf.get(r.parentId)
      if (list) list.push(r.id)
      else childrenOf.set(r.parentId, [r.id])
    }
  }
  const ids = new Set<string>()
  let frontier: string[] = []
  for (const id of rootIds) {
    if (ids.has(id) || !exists.has(id)) continue
    ids.add(id)
    frontier.push(id)
  }
  while (frontier.length > 0) {
    const next: string[] = []
    for (const pid of frontier) {
      for (const cid of childrenOf.get(pid) ?? []) {
        if (ids.has(cid)) continue
        ids.add(cid)
        next.push(cid)
      }
    }
    frontier = next
  }

  const remaining = new Set(ids)
  const liveChildren = new Map<string, number>()
  let leaves: string[] = []
  for (const rid of ids) {
    let n = 0
    for (const cid of childrenOf.get(rid) ?? []) if (ids.has(cid)) n += 1
    liveChildren.set(rid, n)
    if (n === 0) leaves.push(rid)
  }
  let deleted = 0
  while (remaining.size > 0) {
    if (leaves.length === 0) {
      const cycleIds = Array.from(remaining)
      await handle.db.update(sessions).set({ parentId: null }).where(inArray(sessions.id, cycleIds))
      const rows = await handle.db
        .delete(sessions)
        .where(inArray(sessions.id, cycleIds))
        .returning({ id: sessions.id })
      deleted += rows.length
      break
    }
    const rows = await handle.db
      .delete(sessions)
      .where(inArray(sessions.id, leaves))
      .returning({ id: sessions.id })
    deleted += rows.length
    const nextLeaves: string[] = []
    for (const rid of leaves) {
      remaining.delete(rid)
      const pid = parentOf.get(rid)
      if (pid !== null && pid !== undefined && remaining.has(pid)) {
        const n = (liveChildren.get(pid) ?? 0) - 1
        liveChildren.set(pid, n)
        if (n === 0) nextLeaves.push(pid)
      }
    }
    leaves = nextLeaves
  }
  return deleted
}

async function permanentlyDeleteSession(handle: DB, id: string): Promise<number> {
  const [row] = await handle.db
    .select({ id: sessions.id, deletedAt: sessions.deletedAt })
    .from(sessions)
    .where(eq(sessions.id, id))
  if (!row?.deletedAt) return 0
  return deleteSessionSubtrees(handle, [id])
}

async function emptyTrash(handle: DB, projectId?: string): Promise<number> {
  const rows = await handle.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(projectId ? and(softDeleted(), eq(sessions.projectId, projectId)) : softDeleted())
  return deleteSessionSubtrees(
    handle,
    rows.map((r) => r.id),
  )
}

async function purgeTemporarySessions(
  handle: DB,
  retentionMs = 30 * 24 * 60 * 60 * 1000,
): Promise<number> {
  const cutoff = new Date(Date.now() - retentionMs)
  const rows = await handle.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        isNull(sessions.deletedAt),
        inArray(sessions.agentType, ['print', 'workflow']),
        lt(sessions.updatedAt, cutoff),
      ),
    )
  let trashed = 0
  for (const r of rows) {
    if (await softDeleteSession(handle, r.id)) trashed += 1
  }
  return trashed
}

async function upgradeTemporarySession(handle: DB, id: string): Promise<void> {
  await handle.db.update(sessions).set({ agentType: null }).where(eq(sessions.id, id))
}

export {
  clearTrashMarks,
  emptyTrash,
  listDeletedSessions,
  listOrphanDeletedSessions,
  permanentlyDeleteSession,
  purgeDeletedSessions,
  purgeEmptySession,
  purgeEmptySessions,
  purgeTemporarySessions,
  rebindSession,
  rebindUnboundSessions,
  resolveRestoreOwnership,
  restoreSessionCore,
  softDeleteSession,
  softDeleteSessionRows,
  touchTrashSeen,
  upgradeTemporarySession,
}
