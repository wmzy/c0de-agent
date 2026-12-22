import type { SSEStreamingApi } from 'hono/streaming'
import type { Config } from '../../core/config.js'
import type { PermissionRule } from '../../shared/types/config.js'
import type { ServerContext } from '../types.js'
import { emitSseEvent } from '../util/sse.js'
import type { InteractivePermissionChecker } from './interactive.js'
import { createInteractivePermissionChecker } from './interactive.js'

type PermissionMode = 'default' | 'auto'
type TimeoutAction = 'pause' | 'deny'

export function resolvePermissionTimeoutAction(config: Config): TimeoutAction {
  return config.permission.timeoutAction === 'deny' ? 'deny' : 'pause'
}

export type StreamPermissionCheckerOptions = {
  stream: SSEStreamingApi
  sessionId: string
  defaultMode?: PermissionMode
  rules?: PermissionRule[]
  timeoutAction: TimeoutAction
  onPauseExpired: () => void
}

export function createStreamPermissionChecker(
  ctx: ServerContext,
  opts: StreamPermissionCheckerOptions,
): InteractivePermissionChecker {
  const { stream, sessionId } = opts
  return createInteractivePermissionChecker(ctx.permissionStore, {
    ...(opts.rules ? { rules: opts.rules } : {}),
    getMode: () =>
      ctx.sessionPermissionModes.get(sessionId) ?? opts.defaultMode ?? ctx.permissionMode,
    getSessionMode: () => ctx.sessionModes.get(sessionId) ?? 'normal',
    alwaysAllow: () => ctx.sessionAlwaysAllow.get(sessionId) ?? [],
    reportSessionId: sessionId,
    onPermissionRequired: async (req) => {
      await emitSseEvent(stream, 'permission_required', { _tag: 'permission_required', ...req })
    },
    onPermissionTimeout: (req) => {
      void emitSseEvent(stream, 'permission_timeout', {
        _tag: 'permission_timeout',
        ...req,
        timeoutAction: opts.timeoutAction,
      })
    },
    onPermissionExpired: (req) => {
      if (opts.timeoutAction === 'pause') opts.onPauseExpired()
      void emitSseEvent(stream, 'permission_expired', {
        _tag: 'permission_expired',
        ...req,
        timeoutAction: opts.timeoutAction,
      })
    },
  })
}
