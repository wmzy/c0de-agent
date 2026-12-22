import type { Context } from 'hono'
import { Hono } from 'hono'
import { applyScopedPatch, loadConfigScopes, saveConfigScoped } from '../../core/config.js'
import { getLogger } from '../../core/logger.js'
import {
  isPermissionMode,
  mutateSessionMetadata,
  readSessionMetadata,
} from '../../session/session.js'
import { isSessionMode } from '../../shared/permissions.js'
import { errorMessage } from '../../shared/utils/string.js'
import { apiError } from '../middleware/error.js'
import { uuidParamOr404 } from '../middleware/uuid-param.js'
import { getLiveSessionOr404 } from '../runtime/session-guards.js'
import type { ServerContext } from '../types.js'
import { rebuildServerConfig } from '../util/config-sync.js'
import { readJsonObject } from '../util/json-body.js'
import { SESSION_NOT_FOUND_MESSAGE } from './session.js'

const permissionsLogger = getLogger('server.permissions')

async function ensureSessionModeLoaded(
  ctx: ServerContext,
  sessionId: string,
  metaRow?: { metadata: unknown } | null,
): Promise<void> {
  if (ctx.sessionPermissionModes.has(sessionId)) return
  const row = metaRow !== undefined ? metaRow : await readSessionMetadata(ctx.db, sessionId)
  const mode = (row?.metadata as Record<string, unknown> | undefined)?.permissionMode
  if (isPermissionMode(mode)) {
    ctx.sessionPermissionModes.set(sessionId, mode)
  }
}

async function ensureSessionAllowLoaded(
  ctx: ServerContext,
  sessionId: string,
  metaRow?: { metadata: unknown } | null,
): Promise<void> {
  if (ctx.sessionAlwaysAllow.has(sessionId)) return
  const row = metaRow !== undefined ? metaRow : await readSessionMetadata(ctx.db, sessionId)
  const list = (row?.metadata as { alwaysAllow?: unknown } | undefined)?.alwaysAllow
  ctx.sessionAlwaysAllow.set(
    sessionId,
    Array.isArray(list) ? list.filter((t): t is string => typeof t === 'string') : [],
  )
}

async function ensurePlanModeLoaded(
  ctx: ServerContext,
  sessionId: string,
  metaRow?: { metadata: unknown } | null,
): Promise<void> {
  if (ctx.sessionModes.has(sessionId)) return
  const row = metaRow !== undefined ? metaRow : await readSessionMetadata(ctx.db, sessionId)
  const mode = (row?.metadata as Record<string, unknown> | undefined)?.sessionMode
  ctx.sessionModes.set(sessionId, isSessionMode(mode) ? mode : 'normal')
}

function invalidModeResponse(c: Context): Response {
  return apiError(c, 400, 'INVALID_MODE', "mode 必须是 'default' 或 'auto'")
}

function invalidSessionModeResponse(c: Context): Response {
  return apiError(c, 400, 'INVALID_SESSION_MODE', "sessionMode 必须是 'normal' 或 'plan'")
}

function createPermissionsRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  const guardSessionId = async (
    c: Context,
    next: () => Promise<void>,
  ): Promise<Response | undefined> => {
    const sessionId = c.req.param('sessionId') ?? ''
    const bad = uuidParamOr404(c, 'sessionId', 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE)
    if (bad) return bad
    const live = await getLiveSessionOr404(ctx, c, sessionId, {
      notFoundMessage: SESSION_NOT_FOUND_MESSAGE,
      deletedMessage: SESSION_NOT_FOUND_MESSAGE,
    })
    if (!live.ok) return live.response
    await next()
  }
  app.use('/:sessionId', guardSessionId)
  app.use('/:sessionId/always-allow', guardSessionId)
  app.use('/:sessionId/always-allow/*', guardSessionId)

  app.get('/', (c) => {
    return c.json({ mode: ctx.permissionMode })
  })

  app.put('/', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const mode = parsed.body.mode
    if (!isPermissionMode(mode)) return invalidModeResponse(c)
    ctx.permissionMode = mode
    try {
      const scopes = loadConfigScopes(ctx.cwd)
      const next = applyScopedPatch(scopes.global ?? {}, {
        permission: { defaultMode: mode },
      })
      await saveConfigScoped('global', ctx.cwd, next)
      await rebuildServerConfig(ctx)
    } catch (err) {
      permissionsLogger.warn(
        `[permissions] 全局默认模式持久化失败（本次运行仍生效）：${errorMessage(err)}`,
      )
    }
    return c.json({ mode: ctx.permissionMode })
  })

  app.get('/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId')
    const metaRow = await readSessionMetadata(ctx.db, sessionId)
    await ensureSessionModeLoaded(ctx, sessionId, metaRow)
    await ensurePlanModeLoaded(ctx, sessionId, metaRow)
    await ensureSessionAllowLoaded(ctx, sessionId, metaRow)
    return c.json({
      mode: ctx.sessionPermissionModes.get(sessionId) ?? ctx.permissionMode,
      alwaysAllow: ctx.sessionAlwaysAllow.get(sessionId) ?? [],
      sessionMode: ctx.sessionModes.get(sessionId) ?? 'normal',
    })
  })

  app.put('/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const hasMode = Object.hasOwn(parsed.body, 'mode')
    const hasSessionMode = Object.hasOwn(parsed.body, 'sessionMode')
    const mode = parsed.body.mode
    const sessionMode = parsed.body.sessionMode
    if (hasMode && mode !== undefined && !isPermissionMode(mode)) return invalidModeResponse(c)
    if (hasSessionMode && sessionMode !== undefined && !isSessionMode(sessionMode)) {
      return invalidSessionModeResponse(c)
    }
    if (!hasMode && !hasSessionMode) {
      return apiError(c, 400, 'BAD_REQUEST', 'mode 或 sessionMode 至少提供一个')
    }
    if (hasMode) {
      if (mode === undefined) {
        ctx.sessionPermissionModes.delete(sessionId)
      } else {
        ctx.sessionPermissionModes.set(sessionId, mode as 'default' | 'auto')
      }
    }
    if (hasSessionMode) {
      if (sessionMode === undefined) {
        ctx.sessionModes.delete(sessionId)
      } else {
        ctx.sessionModes.set(sessionId, sessionMode as 'normal' | 'plan')
      }
    }
    await mutateSessionMetadata(ctx.db, sessionId, (meta) => {
      if (hasMode) {
        if (mode === undefined) delete meta.permissionMode
        else meta.permissionMode = mode as 'default' | 'auto'
      }
      if (hasSessionMode) {
        if (sessionMode === undefined) delete meta.sessionMode
        else meta.sessionMode = sessionMode as 'normal' | 'plan'
      }
      return meta
    })
    return c.json({
      mode: ctx.sessionPermissionModes.get(sessionId) ?? ctx.permissionMode,
      sessionMode: ctx.sessionModes.get(sessionId) ?? 'normal',
    })
  })

  app.get('/:sessionId/pending', (c) => {
    const sessionId = c.req.param('sessionId')
    const pending = ctx.permissionStore.pendingForSession(sessionId)
    return c.json({ pending })
  })

  app.post('/:sessionId/always-allow', async (c) => {
    const sessionId = c.req.param('sessionId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const tool = parsed.body.tool
    if (typeof tool !== 'string' || tool.length === 0) {
      return apiError(c, 400, 'BAD_REQUEST', 'tool is required')
    }
    await ensureSessionAllowLoaded(ctx, sessionId)
    const list = ctx.sessionAlwaysAllow.get(sessionId) ?? []
    if (!list.includes(tool)) list.push(tool)
    ctx.sessionAlwaysAllow.set(sessionId, list)
    await mutateSessionMetadata(ctx.db, sessionId, (meta) => {
      meta.alwaysAllow = list
    })
    return c.json({ alwaysAllow: list })
  })

  app.delete('/:sessionId/always-allow/:tool', async (c) => {
    const sessionId = c.req.param('sessionId')
    const tool = c.req.param('tool')
    await ensureSessionAllowLoaded(ctx, sessionId)
    const list = (ctx.sessionAlwaysAllow.get(sessionId) ?? []).filter((t) => t !== tool)
    ctx.sessionAlwaysAllow.set(sessionId, list)
    await mutateSessionMetadata(ctx.db, sessionId, (meta) => {
      if (list.length === 0) delete meta.alwaysAllow
      else meta.alwaysAllow = list
    })
    return c.json({ alwaysAllow: list })
  })

  return app
}

export { createPermissionsRoute }
