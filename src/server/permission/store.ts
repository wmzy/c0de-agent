import { clampTimerDelay } from '../../shared/timer.js'
import type { PermissionResult } from '../../tools/types.js'

const DEFAULT_PERMISSION_TIMEOUT_MS = 5 * 60 * 1000
const DEFAULT_PERMISSION_EXPIRE_GRACE_MS = 25 * 60 * 1000

type PermissionRequest = {
  toolCallId: string
  tool: string
  input: unknown
  sessionId?: string
}

type PendingPermission = {
  request: PermissionRequest
  resolve: (result: PermissionResult) => void
  onTimeout?: (request: PermissionRequest) => void
  onExpired?: (request: PermissionRequest) => void
}

type StoredPermission = PendingPermission & {
  timer: ReturnType<typeof setTimeout>
}

type PermissionStoreOptions = {
  timeoutMs?: number
  expireGraceMs?: number
  onTimeout?: (request: PermissionRequest) => void
}

type PermissionStore = {
  register(toolCallId: string, pending: PendingPermission): void
  resolve(toolCallId: string, approved: boolean): boolean
  has(toolCallId: string): boolean
  size(): number
  pendingForSession(sessionId: string): PermissionRequest | null
  countForSessions(sessionIds: ReadonlySet<string>): number
  dispose(): void
}

function createPermissionStore(opts: PermissionStoreOptions = {}): PermissionStore {
  const timeoutMs = clampTimerDelay(opts.timeoutMs, DEFAULT_PERMISSION_TIMEOUT_MS, 1)
  const expireGraceMs = clampTimerDelay(opts.expireGraceMs, DEFAULT_PERMISSION_EXPIRE_GRACE_MS, 1)
  const pending = new Map<string, StoredPermission>()

  const settle = (toolCallId: string, result: PermissionResult): boolean => {
    const p = pending.get(toolCallId)
    if (!p) return false
    clearTimeout(p.timer)
    pending.delete(toolCallId)
    p.resolve(result)
    return true
  }

  return {
    register(toolCallId, entry) {
      const existing = pending.get(toolCallId)
      if (existing) clearTimeout(existing.timer)

      const timer = setTimeout(() => {
        if (!entry.onTimeout) {
          settle(toolCallId, { _tag: 'deny', reason: 'Permission request timed out' })
          return
        }
        entry.onTimeout(entry.request)
        const expireTimer = setTimeout(() => {
          const cur = pending.get(toolCallId)
          if (!cur) return
          pending.set(toolCallId, { ...cur, timer: expireTimer })
          cur.onExpired?.(cur.request)
          settle(toolCallId, { _tag: 'deny', reason: 'Permission request expired' })
        }, expireGraceMs)
        const cur = pending.get(toolCallId)
        if (cur) pending.set(toolCallId, { ...cur, timer: expireTimer })
      }, timeoutMs)
      pending.set(toolCallId, { ...entry, timer })
    },
    resolve(toolCallId, approved) {
      return settle(
        toolCallId,
        approved ? { _tag: 'allow' } : { _tag: 'deny', reason: 'User denied permission' },
      )
    },
    has(toolCallId) {
      return pending.has(toolCallId)
    },
    size() {
      return pending.size
    },
    pendingForSession(sessionId) {
      for (const p of pending.values()) {
        if (p.request.sessionId === sessionId) return p.request
      }
      return null
    },
    countForSessions(sessionIds) {
      let n = 0
      for (const p of pending.values()) {
        if (p.request.sessionId && sessionIds.has(p.request.sessionId)) n += 1
      }
      return n
    },
    dispose() {
      for (const [id, p] of pending) {
        clearTimeout(p.timer)
        p.resolve({ _tag: 'deny', reason: 'Server context disposed (hot reload)' })
        pending.delete(id)
      }
    },
  }
}

export type { PendingPermission, PermissionRequest, PermissionStore, PermissionStoreOptions }
export { createPermissionStore, DEFAULT_PERMISSION_EXPIRE_GRACE_MS, DEFAULT_PERMISSION_TIMEOUT_MS }
