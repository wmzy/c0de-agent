import { getLogger } from '../core/logger.js'
import { createLspClient, type LspSpawn } from './client.js'
import { resolveBinary } from './servers.js'
import type { LspClient, LspServerDef } from './types.js'

const logger = getLogger('lsp.manager')

const DEFAULT_IDLE_MS = 5 * 60_000

type ManagedEntry = {
  client: LspClient
  ready: Promise<void>
  restarts: number
  idleTimer?: ReturnType<typeof setTimeout>
}

type LspManagerOptions = {
  spawn?: LspSpawn
  idleMs?: number
}

type LspManager = {
  acquire: (server: LspServerDef, workspaceRoot: string) => Promise<LspClient>
  disposeAll: () => Promise<void>
}

function createLspManager(opts: LspManagerOptions = {}): LspManager {
  const idleMs = opts.idleMs === undefined ? DEFAULT_IDLE_MS : opts.idleMs
  const entries = new Map<string, ManagedEntry>()

  const keyOf = (server: LspServerDef, workspaceRoot: string): string =>
    `${server.name}:${workspaceRoot}`

  const clearIdle = (key: string): void => {
    const entry = entries.get(key)
    if (entry?.idleTimer) clearTimeout(entry.idleTimer)
  }

  const resetIdle = (key: string): void => {
    const entry = entries.get(key)
    if (!entry) return
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    if (idleMs <= 0) return
    entry.idleTimer = setTimeout(() => {
      logger.info(`idle ${idleMs}ms: shutting down ${key}`)
      entries.delete(key)
      void entry.client.dispose()
    }, idleMs)
    entry.idleTimer.unref?.()
  }

  const disposeAll = async (): Promise<void> => {
    const all = Array.from(entries.values())
    entries.clear()
    for (const entry of all) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer)
    }
    await Promise.allSettled(all.map((entry) => entry.client.dispose()))
  }

  const acquire = async (server: LspServerDef, workspaceRoot: string): Promise<LspClient> => {
    const key = keyOf(server, workspaceRoot)
    const existing = entries.get(key)
    if (existing) {
      if (!existing.client.isDead()) {
        resetIdle(key)
        await existing.ready
        return existing.client
      }
      if (existing.restarts >= 1) {
        clearIdle(key)
        entries.delete(key)
        await existing.client.dispose().catch(() => {})
        throw new Error(
          `LSP server "${server.name}" (workspace ${workspaceRoot}) keeps exiting; ` +
            'check its binary/version or disable it via lsp.servers.<name>.disabled',
        )
      }
      clearIdle(key)
      entries.delete(key)
      await existing.client.dispose().catch(() => {})
      logger.info(`restarting dead LSP client ${key}`)
    }

    const binary = resolveBinary(server.command, workspaceRoot)
    if (!binary) {
      throw new Error(
        `LSP server "${server.name}" command "${server.command}" not found ` +
          `(checked ${workspaceRoot}/node_modules/.bin and PATH)`,
      )
    }
    const client = createLspClient({
      server,
      binary,
      workspaceRoot,
      ...(opts.spawn ? { spawn: opts.spawn } : {}),
      onActivity: () => resetIdle(key),
    })
    const entry: ManagedEntry = {
      client,
      ready: Promise.resolve(),
      restarts: existing ? existing.restarts + 1 : 0,
    }
    entry.ready = client
      .initialize()
      .then(() => {})
      .catch((e: unknown) => {
        entries.delete(key)
        void client.dispose()
        throw e
      })
    entries.set(key, entry)
    resetIdle(key)
    await entry.ready
    return client
  }

  return { acquire, disposeAll }
}

const defaultLspManager = createLspManager()

export type { LspManager, LspManagerOptions }
export { createLspManager, DEFAULT_IDLE_MS, defaultLspManager }
