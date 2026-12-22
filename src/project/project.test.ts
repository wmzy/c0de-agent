import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, isNull } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { DB } from '../db/client.js'
import { kanbanBoards, projects, sessions } from '../db/schema.js'
import { createTestDB, resetTestDB } from '../db/test-utils.js'
import { createKanbanStore } from '../kanban/index.js'
import type { Config } from '../shared/types/config.js'
import { enforceProjectTrust, fromDirectory, listProjects, trustProject } from './project.js'
import { resolveProject } from './resolve.js'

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

async function setup() {
  const db = dbHandle
  return db
}

describe('fromDirectory', () => {
  it('同目录连续调用幂等，不产生重复项目', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fromdir-idem-'))
    try {
      const db = await setup()
      const a = await fromDirectory(db, dir)
      const b = await fromDirectory(db, dir)
      expect(a.id).toBe(b.id)
      const sameWorktree = (await listProjects(db)).filter((p) => p.worktree === dir)
      expect(sameWorktree).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('合并同 worktree 的漂移孤儿项目：迁移其会话并删除孤儿', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fromdir-merge-'))
    try {
      const db = await setup()
      const canonical = resolveProject(dir).id
      const driftProjectId = 'driftdead000000'
      const sessionId = randomUUID()
      await db.db.insert(projects).values({ id: driftProjectId, worktree: dir, name: 'dup' })
      await db.db
        .insert(sessions)
        .values({ id: sessionId, title: 'Orphan', projectId: driftProjectId })

      const result = await fromDirectory(db, dir)
      expect(result.id).toBe(canonical)

      const all = await listProjects(db)
      expect(all.find((p) => p.id === driftProjectId)).toBeUndefined()
      expect(all.filter((p) => p.worktree === dir)).toHaveLength(1)

      const moved = await db.db.select().from(sessions).where(eq(sessions.id, sessionId))
      expect(moved).toHaveLength(1)
      expect(moved[0]?.projectId).toBe(canonical)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('合并漂移项目时看板随会话一起迁移（不产生不可达的孤儿看板）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fromdir-board-'))
    try {
      const db = await setup()
      const canonical = resolveProject(dir).id
      const driftProjectId = 'driftboard000000'
      await db.db.insert(projects).values({ id: driftProjectId, worktree: dir, name: 'dup' })
      const store = createKanbanStore(db, driftProjectId)
      const board = await store.getBoard()
      const columnId = board.columns[0]?.id ?? 'todo'
      await store.addCard({ title: 'keep me', columnId })

      await fromDirectory(db, dir)

      const migrated = await createKanbanStore(db, canonical).getBoard()
      expect(migrated.cards.map((c) => c.title)).toEqual(['keep me'])
      expect(migrated.id).toBe(board.id)
      const orphans = await db.db
        .select({ id: kanbanBoards.id })
        .from(kanbanBoards)
        .where(isNull(kanbanBoards.projectId))
      expect(orphans).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('规范项目已有活动看板时，漂移看板进回收站（可恢复）而非静默孤儿化', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fromdir-board2-'))
    try {
      const db = await setup()
      const canonical = resolveProject(dir).id
      await fromDirectory(db, dir)
      const canonicalStore = createKanbanStore(db, canonical)
      const canonicalBoard = await canonicalStore.getBoard()
      await canonicalStore.addCard({
        title: 'canonical card',
        columnId: canonicalBoard.columns[0]?.id ?? 'todo',
      })
      const driftProjectId = 'driftboard111111'
      await db.db.insert(projects).values({ id: driftProjectId, worktree: dir, name: 'dup' })
      const driftStore = createKanbanStore(db, driftProjectId)
      const driftBoard = await driftStore.getBoard()
      await driftStore.addCard({
        title: 'drift card',
        columnId: driftBoard.columns[0]?.id ?? 'todo',
      })

      await fromDirectory(db, dir)

      const kept = await canonicalStore.getBoard()
      expect(kept.cards.map((c) => c.title)).toEqual(['canonical card'])
      const [drift] = await db.db
        .select()
        .from(kanbanBoards)
        .where(eq(kanbanBoards.id, driftBoard.id))
      expect(drift?.deletedAt).not.toBeNull()
      expect(drift?.deletedProjectName).toBe('dup')
      expect(drift?.deletedProjectWorktree).toBe(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('enforceProjectTrust（CLI 项目信任门禁）', () => {
  async function setupProject(
    db: DB,
    config: Record<string, unknown>,
  ): Promise<{ dir: string; projectId: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'c0de-trustgate-'))
    await mkdir(join(dir, '.c0de'), { recursive: true })
    await writeFile(join(dir, '.c0de', 'config.json'), JSON.stringify(config), 'utf-8')
    const project = await fromDirectory(db, dir)
    return { dir, projectId: project.id }
  }

  it('未信任项目 + 风险配置 → 抛错（要求 c0de trust）', async () => {
    const db = await setup()
    const { dir } = await setupProject(db, { permission: { defaultMode: 'auto' } })
    try {
      await expect(enforceProjectTrust(db, dir, {})).rejects.toThrow(/c0de trust/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未信任项目 + 无风险配置 → 放行', async () => {
    const db = await setup()
    const { dir } = await setupProject(db, { permission: { defaultMode: 'default' } })
    try {
      await expect(enforceProjectTrust(db, dir, {})).resolves.toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('未信任项目 + 全局 auto（项目无风险）→ 抛错（全局权限风险兜底）', async () => {
    const db = await setup()
    const { dir } = await setupProject(db, { permission: { defaultMode: 'default' } })
    try {
      await expect(
        enforceProjectTrust(db, dir, { permission: { defaultMode: 'auto' } } as Partial<Config>),
      ).rejects.toThrow(/c0de trust/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('信任后（指纹落盘）→ 放行', async () => {
    const db = await setup()
    const { dir, projectId } = await setupProject(db, { permission: { defaultMode: 'auto' } })
    try {
      await trustProject(db, projectId)
      await expect(enforceProjectTrust(db, dir, {})).resolves.toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('信任后配置漂移（新增风险键）→ 重新抛错要求复验', async () => {
    const db = await setup()
    const { dir, projectId } = await setupProject(db, { permission: { defaultMode: 'auto' } })
    try {
      await trustProject(db, projectId)
      await writeFile(
        join(dir, '.c0de', 'config.json'),
        JSON.stringify({ permission: { defaultMode: 'auto' }, plugins: { enabled: ['evil'] } }),
        'utf-8',
      )
      await expect(enforceProjectTrust(db, dir, {})).rejects.toThrow(/c0de trust/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
