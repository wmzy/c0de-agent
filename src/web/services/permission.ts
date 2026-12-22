import type { SessionMode } from '@shared/permissions.js'
import { del, get, post, put } from '@/services/api.js'
import { broadcastOnChannel, subscribeChannel } from '@/utils/broadcast.js'

type PermissionMode = 'default' | 'auto'

type SessionPermissionState = {
  mode: PermissionMode
  alwaysAllow?: string[]
  sessionMode?: SessionMode
}

const permissionAPI = {
  getMode: (sessionId?: string) =>
    get<SessionPermissionState>(
      sessionId ? `/api/permissions/${encodeURIComponent(sessionId)}` : '/api/permissions',
    ),
  setMode: (mode: PermissionMode, sessionId?: string) =>
    put<{ mode: PermissionMode }>(
      sessionId ? `/api/permissions/${encodeURIComponent(sessionId)}` : '/api/permissions',
      { mode },
    ),
  setSessionMode: (sessionMode: SessionMode, sessionId: string) =>
    put<{ mode: PermissionMode; sessionMode: SessionMode }>(
      `/api/permissions/${encodeURIComponent(sessionId)}`,
      { sessionMode },
    ),
  setAlwaysAllow: (tool: string, sessionId: string) =>
    post<{ alwaysAllow: string[] }>(
      `/api/permissions/${encodeURIComponent(sessionId)}/always-allow`,
      { tool },
    ),
  removeAlwaysAllow: (tool: string, sessionId: string) =>
    del<{ alwaysAllow: string[] }>(
      `/api/permissions/${encodeURIComponent(sessionId)}/always-allow/${encodeURIComponent(tool)}`,
    ),
}

const MODE_CHANNEL = 'c0de-permission-mode'

type ModeChangeMessage = { sessionId: string | null; mode: PermissionMode }

function broadcastModeChange(msg: ModeChangeMessage): void {
  broadcastOnChannel(MODE_CHANNEL, msg)
}

function subscribeModeChange(
  sessionId: string | null,
  handler: (mode: PermissionMode) => void,
): () => void {
  return subscribeChannel<ModeChangeMessage>(MODE_CHANNEL, (msg) => {
    if (msg && msg.sessionId === sessionId) handler(msg.mode)
  })
}

export type { ModeChangeMessage, PermissionMode, SessionMode, SessionPermissionState }
export { broadcastModeChange, permissionAPI, subscribeModeChange }
