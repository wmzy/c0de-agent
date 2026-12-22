import { randomUUID } from 'node:crypto'
import { matchPermissionRules } from '../../shared/permission-rules.js'
import { planModeDenial, type SessionMode } from '../../shared/permissions.js'
import type { PermissionRule } from '../../shared/types/config.js'
import type { ToolContext, ToolDef } from '../../shared/types/tool.js'
import type { PermissionChecker, PermissionResult } from '../../tools/types.js'
import type { PermissionRequest, PermissionStore } from './store.js'

export type { PermissionRequest }

type PermissionMode = 'default' | 'auto'

type InteractivePermissionCheckerOptions = {
  alwaysAllow?: string[] | (() => string[])
  alwaysDeny?: string[]
  rules?: PermissionRule[]
  getMode?: () => PermissionMode
  getSessionMode?: () => SessionMode
  onPermissionRequired?: (request: PermissionRequest) => void | Promise<void>
  onPermissionTimeout?: (request: PermissionRequest) => void
  onPermissionExpired?: (request: PermissionRequest) => void
  reportSessionId?: string
}

type InteractivePermissionChecker = PermissionChecker & {
  confirm(toolCallId: string, approved: boolean): boolean
  hasPending(toolCallId: string): boolean
  pendingCount(): number
}

function createInteractivePermissionChecker(
  store: PermissionStore,
  opts: InteractivePermissionCheckerOptions = {},
): InteractivePermissionChecker {
  const allowSet = opts.alwaysAllow
    ? Array.isArray(opts.alwaysAllow)
      ? new Set(opts.alwaysAllow)
      : null
    : null
  const denySet = new Set(opts.alwaysDeny ?? [])

  return {
    check: async (tool: ToolDef, input: unknown, ctx: ToolContext): Promise<PermissionResult> => {
      if (denySet.has(tool.name)) {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is denied by configuration` }
      }
      if (tool.permission === 'deny') {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is disabled` }
      }
      const ruleDecision = matchPermissionRules(opts.rules, tool.name, input, ctx.cwd)
      if (ruleDecision === 'deny') {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is denied by permission rule` }
      }
      if (opts.getSessionMode?.() === 'plan') {
        const denial = planModeDenial(tool.name, input)
        if (denial) return { _tag: 'deny', reason: denial }
      }
      if (ruleDecision === 'allow') {
        return { _tag: 'allow' }
      }
      const dynamicAllowed =
        allowSet === null && typeof opts.alwaysAllow === 'function'
          ? opts.alwaysAllow().includes(tool.name)
          : allowSet?.has(tool.name)
      if (dynamicAllowed || tool.permission === 'auto') {
        return { _tag: 'allow' }
      }

      if (opts.getMode?.() === 'auto') {
        return { _tag: 'allow' }
      }

      const toolCallId = randomUUID()
      const reportedSessionId = opts.reportSessionId ?? ctx.session?.id
      const request: PermissionRequest = {
        toolCallId,
        tool: tool.name,
        input,
        ...(reportedSessionId ? { sessionId: reportedSessionId } : {}),
      }
      const promise = new Promise<PermissionResult>((resolve) => {
        store.register(toolCallId, {
          request,
          resolve,
          ...(opts.onPermissionTimeout ? { onTimeout: opts.onPermissionTimeout } : {}),
          ...(opts.onPermissionExpired ? { onExpired: opts.onPermissionExpired } : {}),
        })
      })
      await opts.onPermissionRequired?.(request)

      const onAbort = (): void => {
        store.resolve(toolCallId, false)
      }
      if (ctx.abort.aborted) {
        store.resolve(toolCallId, false)
      } else {
        ctx.abort.addEventListener('abort', onAbort, { once: true })
      }

      return promise.finally(() => ctx.abort.removeEventListener('abort', onAbort))
    },
    confirm(toolCallId, approved) {
      return store.resolve(toolCallId, approved)
    },
    hasPending(toolCallId) {
      return store.has(toolCallId)
    },
    pendingCount() {
      return store.size()
    },
  }
}

export type { InteractivePermissionChecker, InteractivePermissionCheckerOptions }
export { createInteractivePermissionChecker }
