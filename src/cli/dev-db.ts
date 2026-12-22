import { mkdirSync } from 'node:fs'
import type { DB } from '../db/client.js'
import { createDB, migrateDB } from '../db/index.js'
import { acquireDevDbLock, releaseDevDbLock, resolveDbDir } from '../server/server.js'

export function isDbLockConflict(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.message.includes('Database is locked by another c0de process')) return true
  return err.name === 'RuntimeError' && /abort/i.test(err.message)
}

type WithPersistentDbOptions = {
  onLockConflict?: (err: unknown, dataDir: string) => DB | Promise<DB>
}

export async function withPersistentDb<T>(
  fn: (db: DB) => Promise<T>,
  opts: WithPersistentDbOptions = {},
): Promise<T> {
  const dataDir = resolveDbDir()
  let db: DB
  let holdLock = false
  try {
    mkdirSync(dataDir, { recursive: true })
    acquireDevDbLock(dataDir)
    holdLock = true
    db = await createDB({ driver: 'pglite', dataDir })
    await migrateDB(db)
  } catch (err) {
    if (holdLock) releaseDevDbLock(dataDir)
    holdLock = false
    if (!opts.onLockConflict || !isDbLockConflict(err)) throw err
    db = await opts.onLockConflict(err, dataDir)
  }
  try {
    return await fn(db)
  } finally {
    await db.close()
    if (holdLock) releaseDevDbLock(dataDir)
  }
}
