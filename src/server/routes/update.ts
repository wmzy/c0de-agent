import { Hono } from 'hono'
import { getSession } from '../../session/session.js'
import type { InstallMethod } from '../../update/index.js'
import {
  getCurrentVersion,
  manualInstallCommand,
  performHandoff,
  performInstall,
  serializeSessions,
} from '../../update/index.js'
import { apiError } from '../middleware/error.js'
import { captureForegroundCommand } from '../terminal/pty-manager.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'

function createUpdateRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.get('/', async (c) => {
    const active = ctx.agentManager.listActive()
    const topRuns = active.filter((r) => !r.parentSessionId)
    const affectedSessionIds = new Set<string>(active.map((r) => r.sessionId))
    for (const [initiator, wf] of ctx.workflowBusyBySession) {
      affectedSessionIds.add(initiator)
      affectedSessionIds.add(wf)
    }
    const runs: Array<{
      sessionId: string
      title: string
      agentType?: string
      status?: string
      currentTool?: string
    }> = []
    for (const r of topRuns) {
      let title = r.sessionId.slice(0, 8)
      try {
        const session = await getSession(ctx.db, r.sessionId)
        if (session) title = session.title
      } catch {}
      runs.push({
        sessionId: r.sessionId,
        title,
        ...(r.agentType ? { agentType: r.agentType } : {}),
        ...(r.status ? { status: r.status } : {}),
        ...(r.currentTool ? { currentTool: r.currentTool } : {}),
      })
    }
    const impact = {
      runs,
      terminalCount: ctx.ptyManager.list().length,
      terminals: ctx.ptyManager.list().map((t) => {
        const command = captureForegroundCommand(t.pid)
        return {
          id: t.id,
          title: t.title,
          shell: t.shell,
          cwd: t.cwd,
          ...(command ? { command } : {}),
        }
      }),
      pendingPermissionCount: ctx.permissionStore.countForSessions(affectedSessionIds),
    }

    if (ctx.config.update.enabled === false) {
      const v = getCurrentVersion()
      return c.json({
        hasUpdate: false,
        disabled: true,
        currentVersion: v,
        latestVersion: v,
        impact,
      })
    }
    const cached = ctx.updateScheduler.getLastResult()
    if (cached) return c.json({ ...cached, impact })
    void ctx.updateScheduler.checkNow()
    const v = getCurrentVersion()
    return c.json({
      hasUpdate: false,
      currentVersion: v,
      latestVersion: v,
      impact,
    })
  })

  app.post('/apply', async (c) => {
    if (!ctx.handoff) {
      return apiError(
        c,
        409,
        'HOT_UPDATE_UNAVAILABLE',
        '热更新仅在独立 serve 进程可用（dev 模式请手动更新）',
      )
    }
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body
    const rerunIds = new Set(
      Array.isArray(body.rerunTerminalIds)
        ? body.rerunTerminalIds.filter((x): x is string => typeof x === 'string')
        : [],
    )
    const result = await ctx.updateScheduler.checkNow()
    if (!result.hasUpdate) {
      if (result.checkError) {
        return apiError(
          c,
          502,
          'UPDATE_CHECK_FAILED',
          '无法检查最新版本（registry 连接失败），请检查网络后重试',
        )
      }
      return apiError(c, 409, 'NO_UPDATE', '已是最新版本，无需热更新')
    }

    const install = await performInstall({})
    if (install._tag === 'install_failed') {
      return apiError(c, 409, 'INSTALL_FAILED', install.error, {
        command: manualInstallCommand('c0de-agent'),
      })
    }
    if (install._tag === 'manual_install_required') {
      return apiError(c, 409, 'MANUAL_UPDATE_REQUIRED', install.error, {
        command: install.command,
      })
    }
    const method: InstallMethod = { kind: install.installMethod as 'npm' | 'pnpm' }

    const pauseTimeoutMs = ctx.config.update.pauseTimeoutMs ?? 30_000
    const pauseResult = await ctx.agentManager.pauseAll(pauseTimeoutMs)

    const snapshot = await serializeSessions(
      ctx.db,
      ctx.config,
      ctx.ptyManager.list().map((t) => {
        const command = rerunIds.has(t.id) ? captureForegroundCommand(t.pid) : null
        return {
          id: t.id,
          shell: t.shell,
          cwd: t.cwd,
          title: t.title,
          ...(t.projectId ? { projectId: t.projectId } : {}),
          ...(command ? { command } : {}),
        }
      }),
    )
    const r = await performHandoff(snapshot, method, {
      handoffPort: ctx.handoff.port,
      port: ctx.port,
      ...(ctx.host ? { host: ctx.host } : {}),
      authToken: ctx.authManager?.bootstrap ?? ctx.authToken,
    })
    if (r._tag !== 'success') {
      for (const id of pauseResult.pausedIds) {
        ctx.agentManager.resume(id)
      }
      return apiError(c, 500, 'HOT_UPDATE_FAILED', `${r._tag}: ${r.error}`, {
        resumedSessions: pauseResult.pausedIds.length,
      })
    }
    return c.json({
      ok: true,
      snapshotPath: r.snapshotPath,
      latestVersion: result.latestVersion,
      installMethod: r.installMethod,
      pausedSessions: pauseResult.paused,
      forcedAbort: pauseResult.forcedAbort,
    })
  })

  return app
}

export { createUpdateRoute }
