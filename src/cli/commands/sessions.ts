// src/cli/commands/sessions.ts — CLI 会话管理（P3：清理 print 模式积累的 CLI 会话）。
//
// c0de chat 每次运行都创建 source='cli' 会话且被 Web 会话树排除，
// 此前无任何 CLI 途径列出/清理，垃圾数据只增不减。
// 子命令本体（参数解析、门禁、输出文案）只有 runSessions 一份，数据面经
// SessionsBackend 注入：本地实现复用 withAgentDeps 的持久库生命周期（serve
// 未运行时独占写库）；serve 运行中由 dispatch 先探测并换用 REST 实现
// （cli/client/remote-sessions.ts），两种模式的命令行为天然同构。
//
// P1 闭环修复：delete 移入回收站后必须有 CLI 恢复途径（此前文案承诺
// 「60 天内可恢复」但 CLI 无 restore 子命令，恢复只能绕道 Web 界面）。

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

/** 列表展示所需的最小会话形状（本地 Session 与服务端会话 DTO 均满足）。 */
type SessionsListItem = {
  id: string
  title: string
  source?: 'web' | 'cli' | null
  updatedAt: number
  deletedAt?: number | null
}

/**
 * 还原后的连带提示输入（计数与服务端 restore 响应字段同名同义）。adoptedCount
 * 与 unownedCount 是连带还原会话的两种归属去向，各由一侧数据面产生。
 */
type RestoreNotes = {
  restoredAncestorCount: number
  crossedBatchAncestor: boolean
  leftBehindDescendantCount: number
  /** 连带还原且已一并归属到落定项目的会话数（服务端 ownership.adoptedCount）。 */
  adoptedCount?: number
  /** 目标会话无归属时，连带还原且同样无归属的会话数（本地：restoredIds - 1）。 */
  unownedCount?: number
}

/** restore 的归属文案；计数提示由命令本体按 notes 统一追加在归属文案之后。 */
type RestoreOutcome = {
  lines: string[]
  notes: RestoreNotes
}

/**
 * `c0de sessions` 的数据面，本地库与 REST 客户端各一份实现。归属文案由实现
 * 自述而非共用：本地拿得到归属失败的具体原因（rebuild-failed 的错误、
 * missing-directory、no-candidate），服务端响应只回 orphaned 布尔——数据面
 * 的差异不假装一致。
 */
type SessionsBackend = {
  /** 全部未删除会话（含 CLI 来源）。 */
  list(): Promise<SessionsListItem[]>
  /** 软删除（移入回收站）；会话不存在或已删除 → false。 */
  softDelete(id: string): Promise<boolean>
  /** 从回收站还原并落定归属；projectPath 是 --project 显式归属出口。会话不存在或未删除 → null。 */
  restore(id: string, projectPath: string | undefined): Promise<RestoreOutcome | null>
  /**
   * 回收站列表（列出即标记「已看到」）；projectPath 是 --project 作用域限定，
   * 目录不存在时抛错。scoped = 是否已限定到单个项目。
   */
  listDeleted(
    projectPath: string | undefined,
  ): Promise<{ sessions: SessionsListItem[]; scoped: boolean }>
  /** 清空回收站，返回删除数。 */
  emptyTrash(): Promise<number>
  /** 永久删除单条（含派生分支），返回删除数；不在回收站 → 0。 */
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

/** --project <路径>：restore 的显式归属出口 / deleted 的作用域限定。 */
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

/** 回收站列表；未限定 --project 时先提示全库「看到」标记会启动的倒计时副作用。 */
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

/** purge 的参数门禁：<id> 或 --all 必居其一，永久操作必须 --yes。 */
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

/** purge 结果文案；单条删除数为 0 即不在回收站（本地与远端 404 同文案）。 */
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

/** 连带还原的父会话 / 跨批次 / 滞留分支 / 连带会话归属去向提示。 */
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

/** 本地库数据面（serve 未运行时独占写库）。 */
function createLocalSessionsBackend(db: DB): SessionsBackend {
  return {
    list: () => listAllSessions(db),
    softDelete: (id) => softDeleteSession(db, id),

    async restore(id, projectPath) {
      // P1：与 server restore 路由（routes/session.ts）同口径改用 restoreSessionCore 拿
      // RestoreResult（restoredIds + 祖先/滞留计数）——连带还原的祖先/后代需要收养与
      // 提示，boolean 包装拿不到这些信息。
      const result = await restoreSessionCore(db, id)
      if (!result.restored) return null
      // P2-2：与 Web restore 对齐——归属决策树（目录重建/--project 显式归属/反查/
      // 连带收养）收敛在 resolveRestoreOwnership（server restore 路由同源），此处只
      // 保留 CLI 文案包装。
      // P2 修复：--project <path> 提供显式归属出口（Web 有「归属到当前项目」，
      // CLI 此前只有警告、用户自己修不了）。
      const session = await getSession(db, id)
      const ownership = await resolveRestoreOwnership(db, result.restoredIds, session, {
        explicitProjectPath: projectPath,
      })
      // 目标会话最终仍无归属时连带还原的会话同样无人收养，须如实提示。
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
        // unowned no-candidate / no-session：无归属线索可尝试。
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

    // 回收站列表：--project <path> 把「看到」标记与列表限定到单个项目（与 Web
    // 按项目分组一致）——缺省全库标记会启动所有项目回收站条目的倒计时。
    // P2：列出即「看到」——CLI-only 用户此前无 Web 回收站可打开，trashSeenAt 永不
    // 写入，60 天保留期永不启动（条目只能等 365 天绝对上限）。此处与 Web 打开
    // 分组同口径标记（仅首次、全量、含孤儿）。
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

/**
 * 子命令本体：参数解析、门禁与输出文案的唯一实现；本地/REST 两种模式的全部
 * 差异都收在 SessionsBackend 里。
 */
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

  // 彻底删除（不可恢复）：purge <id> 单条；purge --all 清空回收站。
  // P2：CLI 回收站闭环——此前 CLI 无永久删除途径，条目只能被动等 purge 任务。
  // 永久操作需 --yes（与 Web 键入确认的「彻底删除/清空回收站」同强度）。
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

/** 本地模式入口。 */
async function runSessionsCommand(ctx: SessionsCommandContext): Promise<void> {
  return runSessions(ctx.args, resolveWrite(ctx), createLocalSessionsBackend(ctx.db))
}

export type { SessionsBackend, SessionsCommandContext }
export { runSessions, runSessionsCommand }
