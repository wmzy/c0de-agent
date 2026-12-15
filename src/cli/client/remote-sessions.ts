// src/cli/client/remote-sessions.ts
// `c0de sessions` 的客户端模式：serve 运行期间经 REST 完成列表/删除/恢复/清空。
// 只实现 SessionsBackend 的数据面；参数解析、门禁与输出文案见
// cli/commands/sessions.ts 的 runSessions（与本地模式同一份）。

import { existsSync } from 'node:fs'
import { resolveWrite } from '../commands/io.js'
import { runSessions, type SessionsBackend } from '../commands/sessions.js'
import type { CommandArgs } from '../parser.js'
import {
  isRemoteStatus,
  type RemoteSession,
  remoteRequest,
  resolveRemoteProject,
  type ServeEndpoint,
} from './serve-client.js'

type RemoteSessionsContext = {
  args: CommandArgs
  endpoint: ServeEndpoint
  write?: (s: string) => void
}

/** POST /api/sessions/:id/restore 的响应（routes/session.ts）。 */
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
  endpoint: ServeEndpoint,
  projectPath: string,
  verb: string,
): Promise<string> {
  if (!existsSync(projectPath)) {
    throw new Error(`sessions ${verb}: 项目目录不存在：${projectPath}`)
  }
  return (await resolveRemoteProject(endpoint, projectPath)).id
}

async function restoreRemote(endpoint: ServeEndpoint, id: string, projectPath: string | undefined) {
  const projectId = projectPath
    ? await projectIdFromOption(endpoint, projectPath, 'restore')
    : undefined
  let result: RestoreResponse
  try {
    result = await remoteRequest<RestoreResponse>(
      endpoint,
      'POST',
      `/api/sessions/${id}/restore`,
      // --project 是显式归属：restoreMode='current-project' 让服务端跳过按
      // worktreePath 自动重建项目、直接归属到该项目（与本地「显式路径优先于
      // worktreePath」同口径）；不传时服务端会先复活原目录对应的项目。
      projectId ? { projectId, restoreMode: 'current-project' } : {},
    )
  } catch (err) {
    if (isRemoteStatus(err, 404)) return null
    throw err
  }
  const lines: string[] = []
  if (result.recreatedProject) {
    lines.push(
      `已恢复会话 ${id}（已重新归属到项目 ${result.recreatedProject.name ?? result.recreatedProject.id}）。\n`,
    )
  } else if (projectPath && result.rebound) {
    lines.push(`已恢复会话 ${id}（已归属到项目 ${projectPath}）。\n`)
  } else if (result.orphaned) {
    // 服务端只回 orphaned 布尔（目录失效/重建失败/无归属线索合一）。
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
  return { lines, notes: result }
}

/** REST 数据面（serve 运行中）；404 统一归一为「未命中」（false / null / 0）。 */
function createRemoteSessionsBackend(endpoint: ServeEndpoint): SessionsBackend {
  return {
    list: () => remoteRequest<RemoteSession[]>(endpoint, 'GET', '/api/sessions?all=1'),

    async softDelete(id) {
      try {
        await remoteRequest(endpoint, 'DELETE', `/api/sessions/${id}`)
        return true
      } catch (err) {
        if (isRemoteStatus(err, 404)) return false
        throw err
      }
    },

    restore: (id, projectPath) => restoreRemote(endpoint, id, projectPath),

    async listDeleted(projectPath) {
      const projectId = projectPath
        ? await projectIdFromOption(endpoint, projectPath, 'deleted')
        : undefined
      // 服务端 /deleted 会按作用域标记「已看到」（与本地 touchTrashSeen 同口径）。
      const sessions = await remoteRequest<RemoteSession[]>(
        endpoint,
        'GET',
        `/api/sessions/deleted${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
      )
      return { sessions, scoped: !!projectId }
    },

    async emptyTrash() {
      return (await remoteRequest<{ deleted: number }>(endpoint, 'DELETE', '/api/sessions/deleted'))
        .deleted
    },

    async permanentlyDelete(id) {
      try {
        return (
          await remoteRequest<{ deleted: number }>(
            endpoint,
            'DELETE',
            `/api/sessions/${id}/forever`,
          )
        ).deleted
      } catch (err) {
        if (isRemoteStatus(err, 404)) return 0
        throw err
      }
    },
  }
}

async function runSessionsCommandRemote(ctx: RemoteSessionsContext): Promise<void> {
  return runSessions(ctx.args, resolveWrite(ctx), createRemoteSessionsBackend(ctx.endpoint))
}

export type { RemoteSessionsContext }
export { runSessionsCommandRemote }
