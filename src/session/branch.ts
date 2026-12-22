import { and, eq, isNull, lte } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { compactionArchives, type sessionEntries, sessions } from '../db/schema.js'
import type { HookRunner } from '../plugins/types.js'
import { generateId } from '../shared/index.js'
import type { LLMSegment } from '../shared/types/agent.js'
import { aggregateSegmentUsage } from '../shared/usage.js'
import { getEntries, insertEntry } from './message.js'
import {
  createSession,
  getSession,
  rowToSession,
  sanitizePermissionMetadata,
  webVisibleSessionCondition,
} from './session.js'
import { copyFileSnapshots } from './snapshot.js'
import type { Session, SessionEntry, SessionTreeNode, SessionUsage } from './types.js'

class BranchPointOutOfRangeError extends Error {
  constructor(messageIndex: number) {
    super(`Branch point message index ${messageIndex} out of range`)
    this.name = 'BranchPointOutOfRangeError'
  }
}

function entryToRow(e: SessionEntry, sessionId: string): typeof sessionEntries.$inferInsert {
  const id = generateId()
  const createdAt = new Date(e.createdAt)
  if (!('_tag' in e)) {
    return {
      id,
      sessionId,
      tag: 'message',
      role: e.role,
      content: e.content,
      tokenCount: e.tokenCount,
      createdAt,
    }
  }
  switch (e._tag) {
    case 'compaction':
      return {
        id,
        sessionId,
        tag: 'compaction',
        content: {
          summary: e.summary,
          originalEntryIds: e.originalEntryIds,
          archiveId: e.archiveId,
        },
        tokenCount: e.tokenCount,
        createdAt,
      }
    case 'squash':
      return {
        id,
        sessionId,
        tag: 'squash',
        content: {
          summary: e.summary,
          squashedEntryIds: e.squashedEntryIds,
          archiveId: e.archiveId,
        },
        tokenCount: e.tokenCount,
        createdAt,
      }
    case 'branch_summary':
      return {
        id,
        sessionId,
        tag: 'branch_summary',
        content: { summary: e.summary, sourceSessionId: e.sourceSessionId },
        createdAt,
      }
    case 'steering':
      return { id, sessionId, tag: 'steering', content: { text: e.content }, createdAt }
  }
}

async function forkSession(
  handle: DB,
  sessionId: string,
  messageIndex: number,
  hooks?: HookRunner,
): Promise<Session> {
  const source = await getSession(handle, sessionId)
  if (!source) throw new Error(`Session not found: ${sessionId}`)

  const entries = await getEntries(handle, sessionId)
  const msgEntries = entries.filter((e) => !('_tag' in e))
  const target = msgEntries[messageIndex]
  if (!target) {
    throw new BranchPointOutOfRangeError(messageIndex)
  }
  const targetIdx = entries.findIndex((e) => e.id === target.id)
  const toCopy = entries.slice(0, targetIdx + 1)

  const updated = await handle.db.transaction(async (tx) => {
    const txHandle: DB = { db: tx, close: handle.close }

    const branchPointMs =
      typeof target.createdAt === 'number' ? target.createdAt : new Date(target.createdAt).getTime()

    const forked = await createSession(
      txHandle,
      `Branch of ${source.title}`,
      source.projectId ?? undefined,
      undefined,
      source.source === 'cli' ? 'cli' : 'web',
      undefined,
      source.worktreePath ?? undefined,
    )
    await tx
      .update(sessions)
      .set({ parentId: sessionId, branchPoint: messageIndex })
      .where(eq(sessions.id, forked.id))

    const sourceArchives = await tx
      .select()
      .from(compactionArchives)
      .where(
        and(
          eq(compactionArchives.sessionId, sessionId),
          lte(compactionArchives.createdAt, new Date(branchPointMs)),
        ),
      )
    const archiveIdMap = new Map<string, string>()
    for (const a of sourceArchives) {
      const newId = generateId()
      archiveIdMap.set(a.id, newId)
      await tx.insert(compactionArchives).values({
        id: newId,
        sessionId: forked.id,
        compactionId: a.compactionId,
        archiveType: a.archiveType,
        originalEntries: a.originalEntries,
        fileSnapshots: a.fileSnapshots,
        summary: a.summary,
        tokenCount: a.tokenCount,
        searchableText: a.searchableText,
        createdAt: a.createdAt,
      })
    }

    const inheritedSegments = ((source.metadata as { segments?: LLMSegment[] }).segments ?? [])
      .map((seg) => ({
        ...seg,
        calls: seg.calls.filter((c) => c.timestamp <= branchPointMs),
      }))
      .filter((seg) => seg.calls.length > 0)
    const forkedMeta: Record<string, unknown> = {}
    if (inheritedSegments.length > 0) forkedMeta.segments = inheritedSegments
    Object.assign(forkedMeta, sanitizePermissionMetadata(source.metadata))
    if (Object.keys(forkedMeta).length > 0) {
      await tx.update(sessions).set({ metadata: forkedMeta }).where(eq(sessions.id, forked.id))
    }

    for (const e of toCopy) {
      const row = entryToRow(e, forked.id)
      if (row.tag === 'compaction' || row.tag === 'squash') {
        const content = row.content as { archiveId?: unknown }
        if (typeof content.archiveId === 'string' && archiveIdMap.has(content.archiveId)) {
          row.content = { ...content, archiveId: archiveIdMap.get(content.archiveId) }
        }
      }
      await insertEntry(txHandle, row)
    }

    await insertEntry(txHandle, {
      id: generateId(),
      sessionId: forked.id,
      tag: 'branch_summary',
      content: {
        summary: `Branched from session ${sessionId} at message ${messageIndex}`,
        sourceSessionId: sessionId,
      },
    })

    await copyFileSnapshots(txHandle, sessionId, forked.id, branchPointMs)

    const created = await getSession(txHandle, forked.id)
    if (!created) throw new Error('Forked session not found after creation')
    return created
  })

  if (hooks) {
    try {
      await hooks.fireHooks('session:fork', { source, fork: updated })
    } catch {}
  }
  return updated
}

async function getBranches(handle: DB, sessionId: string): Promise<Session[]> {
  const rows = await handle.db
    .select()
    .from(sessions)
    .where(and(eq(sessions.parentId, sessionId), isNull(sessions.deletedAt)))
  return rows.map(rowToSession)
}

function sessionUsage(session: Session): SessionUsage {
  return aggregateSegmentUsage((session.metadata.segments ?? []) as LLMSegment[])
}

async function getTree(handle: DB): Promise<SessionTreeNode[]> {
  const rows = await handle.db
    .select()
    .from(sessions)
    .where(and(isNull(sessions.deletedAt), webVisibleSessionCondition()))
  const byParent = new Map<string | null, Session[]>()
  const all: Session[] = []
  for (const row of rows) {
    const session = rowToSession(row)
    all.push(session)
    const list = byParent.get(session.parentId) ?? []
    list.push(session)
    byParent.set(session.parentId, list)
  }

  const sortKey = (s: Session): number => s.metadata.lastOpenedAt ?? s.updatedAt ?? s.createdAt ?? 0

  const visited = new Set<string>()
  const build = (parentId: string | null): SessionTreeNode[] =>
    (byParent.get(parentId) ?? [])
      .slice()
      .sort((a, b) => sortKey(b) - sortKey(a))
      .flatMap((session): SessionTreeNode[] => {
        if (visited.has(session.id)) return []
        visited.add(session.id)
        return [
          {
            session,
            children: build(session.id),
            usage: sessionUsage(session),
          },
        ]
      })

  const roots = build(null)
  for (const orphan of all
    .filter((s) => !visited.has(s.id))
    .sort((a, b) => sortKey(b) - sortKey(a))) {
    if (visited.has(orphan.id)) continue
    visited.add(orphan.id)
    roots.push({ session: orphan, children: build(orphan.id), usage: sessionUsage(orphan) })
  }
  return roots
}

export { BranchPointOutOfRangeError, forkSession, getBranches, getTree }
