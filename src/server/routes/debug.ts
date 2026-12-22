import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { resolveDataDir, resolveLogDir } from '../../core/logger.js'
import { redactSecrets, scrubSecrets } from '../../core/redact.js'
import { getCurrentVersion } from '../../update/version.js'
import type { ServerContext } from '../types.js'

const MAX_LOG_LINES = 200

async function readRecentLogLines(logDir: string): Promise<string[]> {
  let names: string[]
  try {
    names = await fs.readdir(logDir)
  } catch {
    return []
  }
  const logFiles = names
    .filter((name) => name.endsWith('.log'))
    .sort()
    .reverse()
  const collected: string[][] = []
  let total = 0
  for (const name of logFiles) {
    const text = await fs.readFile(join(logDir, name), 'utf-8').catch(() => '')
    if (!text) continue
    const lines = text.split('\n').filter((line) => line.trim().length > 0)
    collected.unshift(lines)
    total += lines.length
    if (total >= MAX_LOG_LINES) break
  }
  const all = collected.flat()
  return all.slice(-MAX_LOG_LINES)
}

async function listTables(ctx: ServerContext): Promise<string[]> {
  try {
    const result = await ctx.db.db.execute(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    )
    return result.rows
      .map((row) => row.table_name)
      .filter((name): name is string => typeof name === 'string')
  } catch {
    return []
  }
}

function createDebugRoute(ctx: ServerContext) {
  const app = new Hono()

  app.get('/bundle', async (c) => {
    const dataDir = resolveDataDir()
    const logDir = resolveLogDir()
    const rawLines = await readRecentLogLines(logDir)
    const logs = rawLines.map((line) => scrubSecrets(line).text)
    const tables = await listTables(ctx)
    return c.json({
      generatedAt: new Date().toISOString(),
      version: getCurrentVersion(),
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      dataDir,
      logDir,
      schema: { tables },
      config: redactSecrets(ctx.config),
      logs,
    })
  })

  return app
}

export { createDebugRoute, MAX_LOG_LINES }
