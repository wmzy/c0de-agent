// src/cli/client/remote-sessions.ts
// `c0de sessions` 的客户端模式：serve 运行期间通过 REST 完成列表/删除/恢复/清空。
// 输出文案与本地模式（cli/commands/sessions.ts）保持同构；数据来源换成服务端端点。

import { existsSync } from 'node:fs'
import { resolveWrite } from '../commands/io.js'
import type { CommandArgs } from '../parser.js'
import {
  type RemoteApiError,
  type RemoteSession,
  remoteRequest,
  resolveRemoteProjectId,
  type ServeEndpoint,
} from './serve-client.js'

type RemoteSessionsContext = {
  args: CommandArgs
  endpoint: ServeEndpoint
  write?: (s: string) => void
}

type RestoreResponse = {
  ok: true
  rebound: boolean
  orphaned: boolean
  recreatedProject: { id: string; name: string | null } | null
  restoredAncestorCount: number
  crossedBatchAncestor: boolean
  leftBehindDescendantCount: number
  adoptedCount: number
}

/** --project <path>：存在性校验 + 注册为项目（与本地 deleted 分支同口径）。 */
async function projectIdFromOption(
  ctx: RemoteSessionsContext,
  projectPath: string,
  verb: string,
): Promise<string> {
  if (!existsSync(projectPath)) {
    throw new Error(`sessions ${verb}: 项目目录不存在：${projectPath}`)
  }
  return resolveRemoteProjectId(ctx.endpoint, projectPath)
}

async function runSessionsCommandRemote(ctx: RemoteSessionsContext): Promise<void> {
  const write = resolveWrite(ctx)
  const sub = ctx.args.positionals[0] ?? 'list'

  if (sub === 'list') {
    const sessions = await remoteRequest<RemoteSession[]>(
      ctx.endpoint,
      'GET',
      '/api/sessions?all=1',
    )
    if (sessions.length === 0) {
      write('无会话。\n')
      return
    }
    for (const s of sessions) {
      const source = s.source === 'cli' ? 'cli' : 'web'
      const when = new Date(s.updatedAt).toISOString()
      write(`- [${source}] ${s.title}  (id: ${s.id}, updated ${when})\n`)
    }
    return
  }

  if (sub === 'delete') {
    const id = ctx.args.positionals[1]
    if (!id) throw new Error('sessions delete: a session id is required (use `c0de sessions list`)')
    try {
      await remoteRequest(ctx.endpoint, 'DELETE', `/api/sessions/${id}`)
    } catch (err) {
      if ((err as RemoteApiError).status === 404) {
        throw new Error(`sessions delete: session not found or already deleted: ${id}`)
      }
      throw err
    }
    write(`已删除会话 ${id}（移入回收站，60 天内可用 \`c0de sessions restore ${id}\` 恢复）。\n`)
    return
  }

  if (sub === 'restore') {
    const id = ctx.args.positionals[1]
    if (!id)
      throw new Error('sessions restore: a session id is required (use `c0de sessions list`)')
    const projectPath = ctx.args.options.project as string | undefined
    const projectId = projectPath
      ? await projectIdFromOption(ctx, projectPath, 'restore')
      : undefined
    let result: RestoreResponse
    try {
      result = await remoteRequest<RestoreResponse>(
        ctx.endpoint,
        'POST',
        `/api/sessions/${id}/restore`,
        projectId ? { projectId } : {},
      )
    } catch (err) {
      if ((err as RemoteApiError).status === 404) {
        throw new Error(`sessions restore: session not found or not deleted: ${id}`)
      }
      throw err
    }
    const lines: string[] = []
    if (result.recreatedProject) {
      lines.push(
        `已恢复会话 ${id}（已重新归属到项目 ${result.recreatedProject.name ?? result.recreatedProject.id}）。\n`,
      )
    } else if (result.rebound) {
      lines.push(
        projectPath
          ? `已恢复会话 ${id}（已归属到项目 ${projectPath}）。\n`
          : `已恢复会话 ${id}（已重新归属）。\n`,
      )
    } else if (result.orphaned) {
      lines.push(
        `已恢复会话 ${id}（警告：原项目目录不存在或重建失败，会话未归属任何项目，Web 不可见）。\n`,
      )
      lines.push(`提示：c0de sessions restore ${id} --project <项目路径> 可显式归属。\n`)
    } else {
      lines.push(
        projectPath
          ? `已恢复会话 ${id}（会话已有项目归属，忽略 --project）。\n`
          : `已恢复会话 ${id}。\n`,
      )
    }
    if (result.restoredAncestorCount > 0)
      lines.push(`同时还原了 ${result.restoredAncestorCount} 个父会话。\n`)
    if (result.crossedBatchAncestor)
      lines.push('其中部分父会话来自更早的独立删除批次（跨批次连带还原）。\n')
    if (result.leftBehindDescendantCount > 0)
      lines.push(
        `${result.leftBehindDescendantCount} 个分支仍留在回收站（删除批次不同，需单独恢复）。\n`,
      )
    if (result.adoptedCount > 0)
      lines.push(`连带还原的 ${result.adoptedCount} 个会话已一并归属。\n`)
    for (const line of lines) write(line)
    return
  }

  if (sub === 'deleted') {
    const projectPath = ctx.args.options.project as string | undefined
    const projectId = projectPath
      ? await projectIdFromOption(ctx, projectPath, 'deleted')
      : undefined
    // 服务端 /deleted 会按作用域标记「已看到」（与本地 touchTrashSeen 同口径）。
    const sessions = await remoteRequest<RemoteSession[]>(
      ctx.endpoint,
      'GET',
      `/api/sessions/deleted${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
    )
    if (sessions.length === 0) {
      write('回收站为空。\n')
      return
    }
    if (!projectId) {
      write(
        '（全库回收站。多项目用户建议加 --project <路径> 限定作用域：全库「看到」标记会启动所有项目条目的保留期倒计时。）\n',
      )
    }
    for (const s of sessions) {
      const when = s.deletedAt ? new Date(s.deletedAt).toISOString() : '-'
      write(`- ${s.title}  (id: ${s.id}, deleted ${when})\n`)
    }
    return
  }

  if (sub === 'purge') {
    const all = ctx.args.options.all === true
    const yes = ctx.args.options.yes === true
    const id = ctx.args.positionals[1]
    if (!all && !id) {
      throw new Error(
        'sessions purge: 需要会话 id（purge <id>）或 --all（清空回收站），两者均不可恢复，需 --yes 确认',
      )
    }
    if (!yes) {
      throw new Error(
        all
          ? 'sessions purge --all 将永久删除回收站全部会话，不可恢复。确认执行请加 --yes。'
          : `sessions purge ${id} 将永久删除该会话及其派生分支，不可恢复。确认执行请加 --yes。`,
      )
    }
    const response = all
      ? await remoteRequest<{ deleted: number }>(ctx.endpoint, 'DELETE', '/api/sessions/deleted')
      : await remoteRequest<{ deleted: number }>(
          ctx.endpoint,
          'DELETE',
          `/api/sessions/${id}/forever`,
        ).catch((err: unknown) => {
          if ((err as RemoteApiError).status === 404) {
            throw new Error(`sessions purge: 会话不在回收站或不存在：${id}`)
          }
          throw err
        })
    const deleted = response.deleted
    if (all) {
      write(`已清空回收站（永久删除 ${deleted} 个会话）。\n`)
    } else if (deleted > 0) {
      write(`已永久删除会话 ${id}（含 ${deleted - 1} 个派生会话）。\n`)
    } else {
      throw new Error(`sessions purge: 会话不在回收站或不存在：${id}`)
    }
    return
  }

  throw new Error(
    `sessions: unknown subcommand "${sub}" (expected list|delete|restore|deleted|purge)`,
  )
}

export type { RemoteSessionsContext }
export { runSessionsCommandRemote }
