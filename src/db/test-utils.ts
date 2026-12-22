import { sql } from 'drizzle-orm'
import type { DB } from './client.js'
import { createDB } from './client.js'
import { migrateDB } from './migrate.js'

export async function createTestDB(): Promise<DB> {
  const db = await createDB({ driver: 'pglite' })
  await migrateDB(db)
  return db
}

export async function resetTestDB(db: DB): Promise<void> {
  const tables = await db.db.execute(
    sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
  )
  const names = tables.rows
    .map((row) => {
      const name = Object.values(row)[0]
      return typeof name === 'string' ? `"${name}"` : null
    })
    .filter((n): n is string => n !== null)
  if (names.length === 0) return
  await db.db.execute(sql.raw(`TRUNCATE ${names.join(', ')} CASCADE`))
}
