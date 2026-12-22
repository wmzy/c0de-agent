import { mkdtempSync, rmSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DB } from '../../db/client.js'
import { projects } from '../../db/schema.js'
import { createTestDB, resetTestDB } from '../../db/test-utils.js'
import { memoryFilePath } from '../../memory/storage.js'
import { archiveOriginalEntries } from '../../session/archive.js'
import { appendMessage } from '../../session/message.js'
import { createSession } from '../../session/session.js'
import { generateId } from '../../shared/index.js'
import type { ToolContext } from '../../shared/types/tool.js'
import { recallTool, searchRecall } from './recall.js'

let dbHandle: DB
beforeAll(async () => {
  dbHandle = await createTestDB()
})
afterAll(async () => {
  await dbHandle.close()
})
afterEach(async () => {
  await resetTestDB(dbHandle)
})

async function archive(db: DB, sessionId: string, text: string, summary: string): Promise<string> {
  const message = await appendMessage(db, sessionId, {
    role: 'user',
    content: [{ _tag: 'text', text }],
  })
  return archiveOriginalEntries(db, sessionId, [message], 'compaction', summary, generateId())
}

describe('recall tool', () => {
  it('searches session archives, project archives across sessions, and memory files', async () => {
    const db = dbHandle
    const projectId = 'recall-project'
    await db.db.insert(projects).values({ id: projectId, worktree: '/tmp/recall-project' })
    const otherProjectId = 'other-project'
    await db.db.insert(projects).values({ id: otherProjectId, worktree: '/tmp/other-project' })

    const session = await createSession(db, 'Session A', projectId)
    const otherSession = await createSession(db, 'Session B', projectId)
    const foreignSession = await createSession(db, 'Foreign', otherProjectId)
    const archiveId = await archive(
      db,
      session.id,
      'we decided to use PGLite single-writer mode',
      'DB decision summary',
    )
    await archive(db, otherSession.id, 'PGLite revisited in another session', 'Second summary')
    await archive(db, foreignSession.id, 'PGLite in unrelated project', 'Foreign summary')

    const sessionHits = await searchRecall({
      db,
      sessionId: session.id,
      projectId,
      cwd: '/tmp/recall-project',
      query: 'PGLite',
      scope: 'session',
    })
    expect(sessionHits.scope).toBe('session')
    expect(sessionHits.hits).toHaveLength(1)
    expect(sessionHits.hits[0]?.archiveId).toBe(archiveId)
    expect(sessionHits.hits[0]?.snippet).toContain('PGLite single-writer')

    const projectHits = await searchRecall({
      db,
      sessionId: session.id,
      projectId,
      cwd: '/tmp/recall-project',
      query: 'PGLite',
      scope: 'project',
    })
    expect(projectHits.hits).toHaveLength(2)
    expect(projectHits.hits.map((hit) => hit.sessionId).sort()).toEqual(
      [session.id, otherSession.id].sort(),
    )
    expect(projectHits.hits.every((hit) => hit.summary !== 'Foreign summary')).toBe(true)

    const memoriesRoot = mkdtempSync(join(tmpdir(), 'recall-memory-'))
    try {
      const cwd = '/tmp/recall-project'
      const archPath = memoryFilePath(memoriesRoot, cwd, 'architecture.md')
      await fs.mkdir(join(archPath, '..'), { recursive: true })
      await fs.writeFile(
        archPath,
        '# Architecture\n\nUse PGLite with one writer per repo.\n',
        'utf-8',
      )
      const memoryHits = await searchRecall({
        db,
        sessionId: session.id,
        projectId,
        cwd,
        memoriesRoot,
        query: 'single',
        scope: 'memory',
      })
      expect(memoryHits.hits).toEqual([])
      const exactHits = await searchRecall({
        db,
        sessionId: session.id,
        projectId,
        cwd,
        memoriesRoot,
        query: 'PGLite',
        scope: 'memory',
      })
      expect(exactHits.hits).toHaveLength(1)
      expect(exactHits.hits[0]?.file).toBe('architecture.md')
      expect(exactHits.hits[0]?.snippet).toContain('one writer per repo')
    } finally {
      rmSync(memoriesRoot, { recursive: true, force: true })
    }
  })

  it('validates input and uses ctx.recall callback', async () => {
    const recall = vi.fn(async () => ({
      scope: 'session' as const,
      hits: [
        {
          source: 'session' as const,
          archiveId: 'a1',
          summary: 'Summary',
          snippet: 'remembered detail',
          createdAt: 1_770_000_000_000,
        },
      ],
    }))
    const ctx: ToolContext = {
      cwd: '/tmp',
      session: { id: 's1', cwd: '/tmp' },
      abort: new AbortController().signal,
      recall,
    }
    const result = await recallTool.execute({ query: 'detail', scope: 'session' }, ctx)
    expect(recall).toHaveBeenCalledWith('detail', 'session')
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('remembered detail')
      expect(result.output).toContain('a1')
    }

    expect((await recallTool.execute({ query: '   ' }, ctx))._tag).toBe('error')
    expect((await recallTool.execute({ query: 'x', scope: 'bad' as never }, ctx))._tag).toBe(
      'error',
    )
    const bare: ToolContext = {
      cwd: '/tmp',
      session: { id: 's1', cwd: '/tmp' },
      abort: new AbortController().signal,
    }
    expect((await recallTool.execute({ query: 'x' }, bare))._tag).toBe('error')
  })

  it('returns a clear message when nothing matches', async () => {
    const result = await recallTool.execute(
      { query: 'nothing' },
      {
        cwd: '/tmp',
        session: { id: 's1', cwd: '/tmp' },
        abort: new AbortController().signal,
        recall: async () => ({ scope: 'session', hits: [] }),
      },
    )
    expect(result._tag).toBe('success')
    if (result._tag === 'success') expect(result.output).toContain('No session memory/archive')
  })
})
