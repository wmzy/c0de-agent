import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { and, desc, eq, ilike } from 'drizzle-orm'
import { resolveGlobalConfigDir } from '../../core/config.js'
import type { DB } from '../../db/client.js'
import { compactionArchives, sessions } from '../../db/schema.js'
import { LEARNED_FILE } from '../../memory/learn.js'
import { memoryFilePath } from '../../memory/storage.js'
import { SHARPSHOOTER_MEMORY_FILES } from '../../memory/types.js'
import { searchArchives } from '../../session/archive.js'
import { escapeLikePattern } from '../../session/session.js'
import type {
  RecallHit,
  RecallResult,
  RecallScope,
  ToolDef,
  ToolResult,
} from '../../shared/types/tool.js'
import type { RecallInput } from '../types.js'

const MAX_RECALL_HITS = 10

function makeSnippet(text: string, query: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  const idx = normalized.toLowerCase().indexOf(query.toLowerCase())
  if (idx < 0) return normalized.slice(0, 320)
  const start = Math.max(0, idx - 100)
  const end = Math.min(normalized.length, idx + query.length + 220)
  return `${start > 0 ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`
}

type SearchRecallOptions = {
  db: DB
  sessionId: string
  projectId?: string | null
  cwd: string
  memoriesRoot?: string
  query: string
  scope?: RecallScope
}

async function searchRecall(opts: SearchRecallOptions): Promise<RecallResult> {
  const scope: RecallScope = opts.scope ?? 'session'
  const query = opts.query.trim()
  if (scope === 'session') {
    const archives = await searchArchives(opts.db, opts.sessionId, query)
    const hits: RecallHit[] = archives.slice(0, MAX_RECALL_HITS).map((archive) => ({
      source: 'session',
      archiveId: archive.id,
      sessionId: archive.sessionId,
      summary: archive.summary,
      snippet: makeSnippet(archive.searchableText || archive.summary, query),
      createdAt: archive.createdAt,
    }))
    return { scope, hits }
  }
  if (scope === 'project') {
    if (!opts.projectId) return { scope, hits: [] }
    const pattern = `%${escapeLikePattern(query)}%`
    const rows = await opts.db.db
      .select({
        archiveId: compactionArchives.id,
        sessionId: compactionArchives.sessionId,
        summary: compactionArchives.summary,
        searchableText: compactionArchives.searchableText,
        createdAt: compactionArchives.createdAt,
        sessionTitle: sessions.title,
      })
      .from(compactionArchives)
      .innerJoin(sessions, eq(compactionArchives.sessionId, sessions.id))
      .where(
        and(
          eq(sessions.projectId, opts.projectId),
          ilike(compactionArchives.searchableText, pattern),
        ),
      )
      .orderBy(desc(compactionArchives.createdAt))
      .limit(MAX_RECALL_HITS)
    const hits: RecallHit[] = rows.map((row) => ({
      source: 'project',
      archiveId: row.archiveId,
      sessionId: row.sessionId,
      ...(row.sessionTitle ? { summary: row.sessionTitle } : {}),
      snippet: makeSnippet(row.searchableText ?? row.summary, query),
      createdAt: row.createdAt instanceof Date ? row.createdAt.getTime() : Number(row.createdAt),
    }))
    return { scope, hits }
  }
  const root = opts.memoriesRoot ?? join(resolveGlobalConfigDir(), 'memories')
  const names: string[] = [...SHARPSHOOTER_MEMORY_FILES, LEARNED_FILE]
  const needle = query.toLowerCase()
  const hits: RecallHit[] = []
  for (const name of names) {
    const text = await fs.readFile(memoryFilePath(root, opts.cwd, name), 'utf-8').catch(() => '')
    if (!text) continue
    const matched = text
      .split('\n')
      .filter((line) => line.toLowerCase().includes(needle))
      .slice(0, 5)
    if (matched.length === 0) continue
    hits.push({
      source: 'memory',
      file: name,
      snippet: makeSnippet(matched.join('\n'), query),
    })
    if (hits.length >= MAX_RECALL_HITS) break
  }
  return { scope, hits }
}

function formatRecall(result: RecallResult, query: string): string {
  if (result.hits.length === 0) {
    return `No ${result.scope} memory/archive entries matched "${query}".`
  }
  const lines = [`Found ${result.hits.length} ${result.scope} recall hit(s) for "${query}":`]
  result.hits.forEach((hit, index) => {
    const label =
      hit.file ??
      (hit.summary
        ? `${hit.summary}${hit.archiveId ? ` (archive ${hit.archiveId})` : ''}`
        : hit.source)
    const when = hit.createdAt !== undefined ? ` @ ${new Date(hit.createdAt).toISOString()}` : ''
    lines.push('', `[${index + 1}] ${label}${when}`)
    if (hit.file && hit.archiveId) lines.push(`archive: ${hit.archiveId}`)
    if (hit.file && hit.summary) lines.push(`summary: ${hit.summary}`)
    if (hit.snippet) lines.push(hit.snippet)
  })
  return lines.join('\n')
}

const recallTool: ToolDef = {
  name: 'recall',
  description:
    'Search past context for this project. scope=session searches this session\'s compaction/archive entries; scope=project searches archives across all sessions of the same project; scope=memory searches the project sharpshooter memory files (architecture/product/style/learned). Use for "what did we decide last week" style questions.',
  permission: 'auto',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { type: 'string', description: 'Keyword or phrase to search for.' },
      scope: {
        type: 'string',
        enum: ['session', 'project', 'memory'],
        description: 'Where to search (default session).',
      },
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const { query, scope } = input as RecallInput
    if (typeof query !== 'string' || query.trim().length === 0) {
      return { _tag: 'error', error: 'recall: query must be a non-empty string' }
    }
    if (scope !== undefined && scope !== 'session' && scope !== 'project' && scope !== 'memory') {
      return { _tag: 'error', error: `recall: invalid scope "${String(scope)}"` }
    }
    if (!ctx.recall) {
      return { _tag: 'error', error: 'recall is not available in this runtime' }
    }
    const result = await ctx.recall(query.trim(), scope)
    return {
      _tag: 'success',
      output: formatRecall(result, query.trim()),
      metadata: { scope: result.scope, hits: result.hits.length },
    }
  },
}

export type { SearchRecallOptions }
export { formatRecall, MAX_RECALL_HITS, makeSnippet, recallTool, searchRecall }
