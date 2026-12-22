import { basename } from 'node:path'
import { eq } from 'drizzle-orm'
import { loadConfigScopes } from '../core/config.js'
import type { DB } from '../db/client.js'
import { kanbanBoards, projects, sessions } from '../db/schema.js'
import { activeBoardWhere, softDeleteKanbanBoardById } from '../kanban/store.js'
import { toEpochMs } from '../session/time.js'
import type { Config } from '../shared/types/config.js'
import { type ResolvedProject, resolveProject } from './resolve.js'
import { computeProjectRiskFingerprint, projectTrustNeeded } from './trust.js'

export type Project = {
  id: string
  worktree: string
  vcs: 'git' | null
  name: string | null
  gitRemote: string | null
  createdAt: number
  updatedAt: number
  trustedAt: number | null
  riskFingerprint: string | null
}

function rowToProject(row: typeof projects.$inferSelect): Project {
  return {
    id: row.id,
    worktree: row.worktree,
    vcs: (row.vcs as 'git' | null) ?? null,
    name: row.name,
    gitRemote: row.gitRemote,
    createdAt: toEpochMs(row.createdAt),
    updatedAt: toEpochMs(row.updatedAt),
    trustedAt: row.trustedAt ? toEpochMs(row.trustedAt) : null,
    riskFingerprint: row.riskFingerprint,
  }
}

async function upsertProjectRow(
  db: DB['db'],
  resolved: ResolvedProject,
  name: string,
): Promise<void> {
  await db
    .insert(projects)
    .values({
      id: resolved.id,
      worktree: resolved.worktree,
      vcs: resolved.vcs,
      name,
      gitRemote: resolved.gitRemote,
    })
    .onConflictDoUpdate({
      target: projects.id,
      set: {
        worktree: resolved.worktree,
        vcs: resolved.vcs,
        gitRemote: resolved.gitRemote,
        updatedAt: new Date(),
      },
    })
}

export async function fromDirectory(handle: DB, directory: string): Promise<Project> {
  const resolved = resolveProject(directory)
  const name = basename(resolved.worktree) || resolved.worktree
  await upsertProjectRow(handle.db, resolved, name)

  await mergeDuplicateProjects(handle, resolved.id, resolved.worktree)

  const result = await getProject(handle, resolved.id)
  if (!result) throw new Error(`Project upsert failed for ${directory}`)
  return result
}

async function mergeDuplicateProjects(
  handle: DB,
  canonicalId: string,
  worktree: string,
): Promise<void> {
  const dups = await handle.db.select().from(projects).where(eq(projects.worktree, worktree))
  for (const dup of dups) {
    if (dup.id === canonicalId) continue
    await handle.db
      .update(sessions)
      .set({ projectId: canonicalId })
      .where(eq(sessions.projectId, dup.id))
    await adoptKanbanBoard(handle, dup, canonicalId)
    await handle.db.delete(projects).where(eq(projects.id, dup.id))
  }
}

async function adoptKanbanBoard(
  handle: DB,
  from: { id: string; name: string | null; worktree: string },
  toProjectId: string,
): Promise<void> {
  const [board] = await handle.db
    .select({ id: kanbanBoards.id })
    .from(kanbanBoards)
    .where(activeBoardWhere(from.id))
    .limit(1)
  if (!board) return
  const [existing] = await handle.db
    .select({ id: kanbanBoards.id })
    .from(kanbanBoards)
    .where(activeBoardWhere(toProjectId))
    .limit(1)
  if (!existing) {
    await handle.db
      .update(kanbanBoards)
      .set({ projectId: toProjectId, updatedAt: new Date() })
      .where(eq(kanbanBoards.id, board.id))
    return
  }
  await softDeleteKanbanBoardById(handle, board.id, from.name ?? from.worktree, from.worktree)
}

export async function listProjects(handle: DB): Promise<Project[]> {
  const rows = await handle.db.select().from(projects)
  return rows.map(rowToProject)
}

export async function getProject(handle: DB, id: string): Promise<Project | null> {
  const [row] = await handle.db.select().from(projects).where(eq(projects.id, id))
  return row ? rowToProject(row) : null
}

export async function getByDirectory(handle: DB, directory: string): Promise<Project | null> {
  const resolved = resolveProject(directory)
  return getProject(handle, resolved.id)
}

export async function updateProjectName(
  handle: DB,
  id: string,
  name: string,
): Promise<Project | null> {
  const [row] = await handle.db
    .update(projects)
    .set({ name, updatedAt: new Date() })
    .where(eq(projects.id, id))
    .returning()
  return row ? rowToProject(row) : null
}

export async function trustProject(handle: DB, id: string): Promise<Project | null> {
  const existing = await getProject(handle, id)
  if (!existing) return null
  const scope = loadConfigScopes(existing.worktree).project
  const riskFingerprint = computeProjectRiskFingerprint(scope, { projectDir: existing.worktree })
  const rows = await handle.db
    .update(projects)
    .set({ trustedAt: new Date(), riskFingerprint })
    .where(eq(projects.id, id))
    .returning()
  const row = rows[0]
  return row ? rowToProject(row) : null
}

export async function enforceProjectTrust(
  handle: DB,
  cwd: string,
  globalRaw?: Partial<Config> | undefined,
): Promise<void> {
  const scopes = loadConfigScopes(cwd)
  const effectiveGlobal = globalRaw === undefined ? scopes.global : globalRaw
  let trustedAt: number | null = null
  let riskFingerprint: string | null = null
  try {
    const project = await getByDirectory(handle, cwd)
    trustedAt = project?.trustedAt ?? null
    riskFingerprint = project?.riskFingerprint ?? null
  } catch {}
  const risks = projectTrustNeeded(scopes.project, effectiveGlobal, trustedAt, riskFingerprint, cwd)
  if (risks.length === 0) return
  const globalKinds = new Set(['permission-auto', 'permission-timeout-deny'])
  const globalOnly = risks.every((r) => globalKinds.has(r.kind))
  const sourceNote = globalOnly
    ? '（风险来自全局配置 permission；如有意为之可执行 c0de trust 一次性放行本项目）'
    : ''
  throw new Error(
    `项目目录 ${cwd} 的配置含需要你确认的风险项。\n` +
      `  请先审查后执行 c0de trust <目录> --yes 显式信任；或改用 c0de serve 在浏览器确认。\n` +
      `  风险项：${risks.map((r) => r.kind).join('、')}${sourceNote}`,
  )
}

export async function relocateProject(handle: DB, id: string, directory: string): Promise<Project> {
  const current = await getProject(handle, id)
  if (!current) throw new Error('PROJECT_NOT_FOUND')
  const resolved = resolveProject(directory)

  if (resolved.id === id) {
    await handle.db.transaction(async (tx) => {
      await tx
        .update(projects)
        .set({
          worktree: resolved.worktree,
          vcs: resolved.vcs,
          gitRemote: resolved.gitRemote,
          updatedAt: new Date(),
        })
        .where(eq(projects.id, id))
      await tx
        .update(sessions)
        .set({ worktreePath: resolved.worktree })
        .where(eq(sessions.projectId, id))
    })
  } else {
    const occupied = await getProject(handle, resolved.id)
    if (occupied) {
      throw new Error(`TARGET_OCCUPIED: 目标目录已注册为项目「${occupied.name ?? '未命名项目'}」`)
    }
    await handle.db.transaction(async (tx) => {
      await upsertProjectRow(tx, resolved, current.name ?? basename(resolved.worktree))
      await tx
        .update(sessions)
        .set({ projectId: resolved.id, worktreePath: resolved.worktree })
        .where(eq(sessions.projectId, id))
      await tx
        .update(kanbanBoards)
        .set({ projectId: resolved.id })
        .where(eq(kanbanBoards.projectId, id))
      await tx.delete(projects).where(eq(projects.id, id))
    })
  }

  const result = await getProject(handle, resolved.id)
  if (!result) throw new Error(`Relocate failed for ${directory}`)
  return result
}
