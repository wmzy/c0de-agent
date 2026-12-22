import { existsSync } from 'node:fs'
import type { DB } from '../../db/client.js'
import { fromDirectory } from '../../project/project.js'
import { getSession, listAllSessions } from '../../session/session.js'
import {
  emptyTrash,
  listDeletedSessions,
  permanentlyDeleteSession,
  resolveRestoreOwnership,
  restoreSessionCore,
  softDeleteSession,
  touchTrashSeen,
} from '../../session/trash.js'
import { errorMessage } from '../../shared/utils/string.js'
import type { CommandArgs } from '../parser.js'
import { resolveWrite } from './io.js'

type Write = (s: string) => void

type SessionsListItem = {
  id: string
  title: string
  source?: 'web' | 'cli' | null
  updatedAt: number
  deletedAt?: number | null
}

type RestoreNotes = {
  restoredAncestorCount: number
  crossedBatchAncestor: boolean
  leftBehindDescendantCount: number
  adoptedCount?: number
  unownedCount?: number
}

type RestoreOutcome = {
  lines: string[]
  notes: RestoreNotes
}

type SessionsBackend = {
  list(): Promise<SessionsListItem[]>
  softDelete(id: string): Promise<boolean>
  restore(id: string, projectPath: string | undefined): Promise<RestoreOutcome | null>
  listDeleted(
    projectPath: string | undefined,
  ): Promise<{ sessions: SessionsListItem[]; scoped: boolean }>
  emptyTrash(): Promise<number>
  permanentlyDelete(id: string): Promise<number>
}

type SessionsCommandContext = {
  args: CommandArgs
  db: DB
  write?: (s: string) => void
}

function requireSessionId(args: CommandArgs, verb: 'delete' | 'restore'): string {
  const id = args.positionals[1]
  if (!id)
    throw new Error(`sessions ${verb}: a session id is required (use \`c0de sessions list\`)`)
  return id
}

function projectPathOption(args: CommandArgs): string | undefined {
  return args.options.project as string | undefined
}

function writeSessionList(write: Write, sessions: readonly SessionsListItem[]): void {
  if (sessions.length === 0) {
    write('无会话。\n')
    return
  }
  for (const s of sessions) {
    const source = s.source === 'cli' ? 'cli' : 'web'
    const when = new Date(s.updatedAt).toISOString()
    write(`- [${source}] ${s.title}  (id: ${s.id}, updated ${when})\n`)
  }
}

function writeTrashList(
  write: Write,
  sessions: readonly SessionsListItem[],
  scoped: boolean,
): void {
  if (sessions.length === 0) {
    write('回收站为空。\n')
    return
  }
  if (!scoped) {
    write(
      '（全库回收站。多项目用户建议加 --project <路径> 限定作用域：全库「看到」标记会启动所有项目条目的保留期倒计时。）\n',
    )
  }
  for (const s of sessions) {
    const when = s.deletedAt ? new Date(s.deletedAt).toISOString() : '-'
    write(`- ${s.title}  (id: ${s.id}, deleted ${when})\n`)
  }
}

function parsePurgeArgs(args: CommandArgs): { all: boolean; id: string | undefined } {
  const all = args.options.all === true
  const id = args.positionals[1]
  if (!all && !id) {
    throw new Error(
      'sessions purge: 需要会话 id（purge <id>）或 --all（清空回收站），两者均不可恢复，需 --yes 确认',
    )
  }
  if (args.options.yes !== true) {
    throw new Error(
      all
        ? 'sessions purge --all 将永久删除回收站全部会话，不可恢复。确认执行请加 --yes。'
        : `sessions purge ${id} 将永久删除该会话及其派生分支，不可恢复。确认执行请加 --yes。`,
    )
  }
  return { all, id }
}

function writePurgeResult(
  write: Write,
  result: { all: boolean; id: string | undefined; deleted: number },
): void {
  const { all, id, deleted } = result
  if (all) {
    write(`已清空回收站（永久删除 ${deleted} 个会话）。\n`)
  } else if (deleted > 0) {
    write(`已永久删除会话 ${id}（含 ${deleted - 1} 个派生会话）。\n`)
  } else {
    throw new Error(`sessions purge: 会话不在回收站或不存在：${id}`)
  }
}

function restoreNoteLines(notes: RestoreNotes): string[] {
  const lines: string[] = []
  if (notes.restoredAncestorCount > 0) {
    lines.push(`同时还原了 ${notes.restoredAncestorCount} 个父会话。\n`)
  }
  if (notes.crossedBatchAncestor) {
    lines.push('其中部分父会话来自更早的独立删除批次（跨批次连带还原）。\n')
  }
  if (notes.leftBehindDescendantCount > 0) {
    lines.push(
      `${notes.leftBehindDescendantCount} 个分支仍留在回收站（删除批次不同，需单独恢复）。\n`,
    )
  }
  if (notes.adoptedCount && notes.adoptedCount > 0) {
    lines.push(`连带还原的 ${notes.adoptedCount} 个会话已一并归属。\n`)
  }
  if (notes.unownedCount && notes.unownedCount > 0) {
    lines.push(`警告：连带还原的 ${notes.unownedCount} 个会话均无归属。\n`)
  }
  return lines
}

function createLocalSessionsBackend(db: DB): SessionsBackend {
  return {
    list: () => listAllSessions(db),
    softDelete: (id) => softDeleteSession(db, id),

    async restore(id, projectPath) {
      const result = await restoreSessionCore(db, id)
      if (!result.restored) return null
      const session = await getSession(db, id)
      const ownership = await resolveRestoreOwnership(db, result.restoredIds, session, {
        explicitProjectPath: projectPath,
      })
      let targetUnowned = false
      const lines: string[] = []
      if (ownership.status === 'rebuilt' || ownership.status === 'assigned') {
        lines.push(`已恢复会话 ${id}（已重新归属到项目 ${ownership.project.id}）。\n`)
      } else if (ownership.status === 'owned') {
        lines.push(
          projectPath
            ? `已恢复会话 ${id}（会话已有项目归属，忽略 --project）。\n`
            : `已恢复会话 ${id}。\n`,
        )
      } else if (ownership.status === 'unowned' && ownership.reason === 'rebuild-failed') {
        targetUnowned = true
        lines.push(
          `已恢复会话 ${id}（警告：项目归属失败——${errorMessage(ownership.error)}，会话可能不可见）。\n`,
        )
      } else if (ownership.status === 'unowned' && ownership.reason === 'missing-directory') {
        targetUnowned = true
        lines.push(`已恢复会话 ${id}（警告：原项目目录不存在，会话未归属任何项目，Web 不可见）。\n`)
        lines.push(`提示：c0de sessions restore ${id} --project <项目路径> 可显式归属。\n`)
      } else {
        targetUnowned = true
        lines.push(`已恢复会话 ${id}。\n`)
      }
      return {
        lines,
        notes: {
          restoredAncestorCount: result.restoredAncestorCount,
          crossedBatchAncestor: result.crossedBatchAncestor,
          leftBehindDescendantCount: result.leftBehindDescendantCount,
          unownedCount: targetUnowned ? result.restoredIds.length - 1 : 0,
        },
      }
    },

    async listDeleted(projectPath) {
      let projectId: string | undefined
      if (projectPath) {
        if (!existsSync(projectPath)) {
          throw new Error(`sessions deleted: 项目目录不存在：${projectPath}`)
        }
        projectId = (await fromDirectory(db, projectPath)).id
      }
      await touchTrashSeen(db, projectId ? { projectId } : {})
      return { sessions: await listDeletedSessions(db, projectId), scoped: !!projectId }
    },

    emptyTrash: () => emptyTrash(db),
    permanentlyDelete: (id) => permanentlyDeleteSession(db, id),
  }
}

async function runSessions(
  args: CommandArgs,
  write: Write,
  backend: SessionsBackend,
): Promise<void> {
  const sub = args.positionals[0] ?? 'list'

  if (sub === 'list') {
    writeSessionList(write, await backend.list())
    return
  }

  if (sub === 'delete') {
    const id = requireSessionId(args, 'delete')
    if (!(await backend.softDelete(id))) {
      throw new Error(`sessions delete: session not found or already deleted: ${id}`)
    }
    write(`已删除会话 ${id}（移入回收站，60 天内可用 \`c0de sessions restore ${id}\` 恢复）。\n`)
    return
  }

  if (sub === 'restore') {
    const id = requireSessionId(args, 'restore')
    const outcome = await backend.restore(id, projectPathOption(args))
    if (!outcome) throw new Error(`sessions restore: session not found or not deleted: ${id}`)
    for (const line of [...outcome.lines, ...restoreNoteLines(outcome.notes)]) write(line)
    return
  }

  if (sub === 'deleted') {
    const { sessions, scoped } = await backend.listDeleted(projectPathOption(args))
    writeTrashList(write, sessions, scoped)
    return
  }

  if (sub === 'purge') {
    const { all, id } = parsePurgeArgs(args)
    writePurgeResult(write, {
      all,
      id,
      deleted: all ? await backend.emptyTrash() : await backend.permanentlyDelete(id ?? ''),
    })
    return
  }

  throw new Error(
    `sessions: unknown subcommand "${sub}" (expected list|delete|restore|deleted|purge)`,
  )
}

async function runSessionsCommand(ctx: SessionsCommandContext): Promise<void> {
  return runSessions(ctx.args, resolveWrite(ctx), createLocalSessionsBackend(ctx.db))
}

export type { SessionsBackend, SessionsCommandContext }
export { runSessions, runSessionsCommand }
