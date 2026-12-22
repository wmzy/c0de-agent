import { and, desc, eq } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { fileSnapshots } from '../db/schema.js'
import { sha256Hex } from '../shared/utils/hash.js'
import { toEpochMs } from './time.js'
import { estimateTokens } from './token.js'
import type { FileSnapshot } from './types.js'

function rowToSnapshot(row: typeof fileSnapshots.$inferSelect): FileSnapshot {
  return {
    id: row.id,
    sessionId: row.sessionId,
    filePath: row.filePath,
    content: row.content,
    contentHash: row.contentHash,
    tokenCount: row.tokenCount ?? 0,
    version: row.version ?? 1,
    createdAt: toEpochMs(row.createdAt),
    ...(row.mtimeMs != null ? { mtimeMs: Number(row.mtimeMs) } : {}),
  }
}

function latestSnapshotsByPath(snaps: FileSnapshot[]): Map<string, FileSnapshot> {
  const latest = new Map<string, FileSnapshot>()
  for (const s of snaps) {
    const prev = latest.get(s.filePath)
    if (!prev || s.version > prev.version) latest.set(s.filePath, s)
  }
  return latest
}

async function upsertFileSnapshot(
  handle: DB,
  sessionId: string,
  filePath: string,
  content: string,
  mtimeMs?: number,
): Promise<string> {
  const contentHash = sha256Hex(content)
  const tokenCount = estimateTokens(content)

  const [existing] = await handle.db
    .select()
    .from(fileSnapshots)
    .where(and(eq(fileSnapshots.sessionId, sessionId), eq(fileSnapshots.filePath, filePath)))
    .orderBy(desc(fileSnapshots.version))
    .limit(1)

  const version = (existing?.version ?? 0) + 1
  const effectiveMtimeMs = mtimeMs ?? (existing?.mtimeMs != null ? Number(existing.mtimeMs) : null)
  const [row] = await handle.db
    .insert(fileSnapshots)
    .values({
      sessionId,
      filePath,
      content,
      contentHash,
      tokenCount,
      version,
      ...(effectiveMtimeMs != null ? { mtimeMs: Math.round(effectiveMtimeMs) } : {}),
    })
    .returning()
  if (!row) throw new Error('Failed to insert file snapshot')
  return row.id
}

async function getFileSnapshots(handle: DB, sessionId: string): Promise<FileSnapshot[]> {
  const rows = await handle.db
    .select()
    .from(fileSnapshots)
    .where(eq(fileSnapshots.sessionId, sessionId))
  return rows.map(rowToSnapshot)
}

async function getLatestFileSnapshot(
  handle: DB,
  sessionId: string,
  filePath: string,
): Promise<FileSnapshot | null> {
  const [row] = await handle.db
    .select()
    .from(fileSnapshots)
    .where(and(eq(fileSnapshots.sessionId, sessionId), eq(fileSnapshots.filePath, filePath)))
    .orderBy(desc(fileSnapshots.version))
    .limit(1)
  return row ? rowToSnapshot(row) : null
}

async function checkFileSnapshot(
  handle: DB,
  sessionId: string,
  filePath: string,
): Promise<string | null> {
  const snapshot = await getLatestFileSnapshot(handle, sessionId, filePath)
  return snapshot?.content ?? null
}

async function copyFileSnapshots(
  handle: DB,
  fromSessionId: string,
  toSessionId: string,
  beforeMs?: number,
): Promise<void> {
  const rows = await handle.db
    .select()
    .from(fileSnapshots)
    .where(eq(fileSnapshots.sessionId, fromSessionId))
  const latest = new Map<string, typeof fileSnapshots.$inferSelect>()
  for (const r of rows) {
    if (beforeMs !== undefined) {
      const created = toEpochMs(r.createdAt)
      if (created > beforeMs) continue
    }
    const prev = latest.get(r.filePath)
    if (!prev || (r.version ?? 0) > (prev.version ?? 0)) latest.set(r.filePath, r)
  }
  for (const r of latest.values()) {
    await handle.db.insert(fileSnapshots).values({
      sessionId: toSessionId,
      entryId: r.entryId,
      filePath: r.filePath,
      content: r.content,
      contentHash: r.contentHash,
      tokenCount: r.tokenCount,
      version: r.version,
      mtimeMs: r.mtimeMs,
    })
  }
}

export {
  checkFileSnapshot,
  copyFileSnapshots,
  getFileSnapshots,
  getLatestFileSnapshot,
  latestSnapshotsByPath,
  upsertFileSnapshot,
}
