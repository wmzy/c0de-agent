import type { PgliteDatabase } from 'drizzle-orm/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import * as schema from './schema.js'
import type { DBConfig } from './types.js'

type DB = {
  db: PgliteDatabase<typeof schema>
  close(): Promise<void>
  sync?(): Promise<void>
}

async function createDB(config: DBConfig): Promise<DB> {
  const connection =
    config.dataDir && config.dataDir !== ':memory:' ? { dataDir: config.dataDir } : undefined
  const db = drizzle({ schema, connection })
  const client = db.$client
  return {
    db,
    async close() {
      await client.close()
    },
    async sync() {
      await client.syncToFs().catch(() => {})
    },
  }
}

export type { DB }
export { createDB }
