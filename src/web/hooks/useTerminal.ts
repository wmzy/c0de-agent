import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  loadHeight,
  loadOpen,
  loadPersistedState,
  MAX_HEIGHT,
  MIN_HEIGHT,
  MIN_PANE_FLEX,
  openKey,
  reconcileSizes,
  savePersistedState,
  TERMINAL_HEIGHT_KEY,
} from '@/hooks/terminal-persistence.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { type TerminalInfo, terminalAPI, terminalWsUrl } from '@/services/terminal.js'
import { messageOf } from '@/utils/errors.js'
import { storageSet } from '@/utils/storage.js'

export interface TerminalSession extends TerminalInfo {
  ws: WebSocket | null
  connecting: boolean
  tabId: string
  dead?: 'exited' | 'unreachable'
  exitCode?: number
}

export type SplitDirection = 'horizontal' | 'vertical'

const MAX_RETRY = 6
const RETRY_BASE_MS = 500
const RETRY_CAP_MS = 8_000
const STABLE_MS = 5_000

interface ConnState {
  attempts: number
  nextAt: number
  timer: ReturnType<typeof setTimeout> | null
  stopped: boolean
}

export interface TabSplit {
  direction: SplitDirection
  sizes: number[]
}

export interface TerminalTab {
  id: string
  panes: TerminalSession[]
  split: TabSplit
}

const toSession = (info: TerminalInfo, tabId: string): TerminalSession => ({
  ...info,
  ws: null,
  connecting: false,
  tabId,
})

export function useTerminal(projectId: string) {
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId

  const [sessions, setSessions] = useState<TerminalSession[]>([])
  const [tabSplits, setTabSplits] = useState<Record<string, TabSplit>>({})
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  const [activePaneId, setActivePaneId] = useState<string | null>(null)
  const [height, setHeight] = useState(loadHeight)
  const [open, setOpen] = useState(() => loadOpen(projectId))
  const openRef = useRef(open)
  openRef.current = open
  const [restoring, setRestoring] = useState(true)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const clearCreateError = useCallback(() => setCreateError(null), [])
  const [closeError, setCloseError] = useState<string | null>(null)
  const clearCloseError = useCallback(() => setCloseError(null), [])
  const restoreGuard = useScopeGuard()
  const restoreBrokenRef = useRef(false)

  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const activeTabIdRef = useRef(activeTabId)
  activeTabIdRef.current = activeTabId
  const activePaneIdRef = useRef(activePaneId)
  activePaneIdRef.current = activePaneId

  const tabs: TerminalTab[] = useMemo(() => {
    const map = new Map<string, TerminalSession[]>()
    for (const s of sessions) {
      const list = map.get(s.tabId)
      if (list) {
        list.push(s)
      } else {
        map.set(s.tabId, [s])
      }
    }
    const result: TerminalTab[] = []
    for (const [tabId, panes] of map) {
      const split = tabSplits[tabId] ?? {
        direction: 'horizontal' as SplitDirection,
        sizes: [1],
      }
      const sizes = reconcileSizes(split.sizes, panes.length)
      result.push({ id: tabId, panes, split: { direction: split.direction, sizes } })
    }
    return result
  }, [sessions, tabSplits])

  const updateSession = useCallback((id: string, patch: Partial<TerminalSession>) => {
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)))
  }, [])

  const connRef = useRef(new Map<string, ConnState>())
  const intentionalClose = useRef(new WeakSet<WebSocket>())
  const closedOnce = useRef(new WeakSet<WebSocket>())
  const openedAt = useRef(new WeakMap<WebSocket, number>())
  const disposedRef = useRef(false)
  const connectRef = useRef<(id: string) => void>(() => {})

  const clearConn = useCallback((id: string) => {
    const st = connRef.current.get(id)
    if (st?.timer) clearTimeout(st.timer)
    connRef.current.delete(id)
  }, [])

  const markDead = useCallback(
    (id: string, dead: 'exited' | 'unreachable', exitCode?: number) => {
      clearConn(id)
      connRef.current.set(id, { attempts: 0, nextAt: 0, timer: null, stopped: true })
      updateSession(id, { dead, exitCode, ws: null, connecting: false })
    },
    [clearConn, updateSession],
  )

  const createTerminal = useCallback(
    async (opts?: { cwd?: string; cols?: number; rows?: number; title?: string }) => {
      setCreateError(null)
      let info: TerminalInfo
      try {
        info = await terminalAPI.create({ ...opts, projectId: projectIdRef.current })
      } catch (err) {
        setCreateError(`新建终端失败：${messageOf(err)}`)
        return undefined
      }
      const tabId = info.id
      const session = toSession(info, tabId)
      setSessions((prev) => [...prev, session])
      setTabSplits((prev) => ({ ...prev, [tabId]: { direction: 'horizontal', sizes: [1] } }))
      setActiveTabId(tabId)
      setActivePaneId(info.id)
      return info.id
    },
    [],
  )

  const splitTerminal = useCallback(async (opts?: { cwd?: string; direction?: SplitDirection }) => {
    const tabId = activeTabIdRef.current
    if (!tabId) return undefined

    const tabPanes = sessionsRef.current.filter((s) => s.tabId === tabId)
    if (tabPanes.length === 0) return undefined

    setCreateError(null)
    let info: TerminalInfo
    try {
      info = await terminalAPI.create({ ...opts, projectId: projectIdRef.current })
    } catch (err) {
      setCreateError(`分屏失败：${messageOf(err)}`)
      return undefined
    }
    const session = toSession(info, tabId)
    setSessions((prev) => [...prev, session])

    setTabSplits((prev) => {
      const existing = prev[tabId] ?? { direction: 'horizontal' as SplitDirection, sizes: [1] }
      const direction = opts?.direction ?? existing.direction
      const oldSizes = reconcileSizes(existing.sizes, tabPanes.length)
      const newSizes = [...oldSizes.map((s) => s * 0.5), 0.5]
      return { ...prev, [tabId]: { direction, sizes: newSizes } }
    })

    setActivePaneId(info.id)
    return info.id
  }, [])

  const closeSocket = useCallback((ws: WebSocket | null) => {
    if (!ws) return
    intentionalClose.current.add(ws)
    ws.close()
  }, [])

  const handleSocketClosed = useCallback(
    (ws: WebSocket, id: string, code: number) => {
      if (closedOnce.current.has(ws)) return
      closedOnce.current.add(ws)
      if (intentionalClose.current.has(ws)) return
      if (disposedRef.current) return
      const st = connRef.current.get(id)
      if (st?.stopped) return
      if (code === 1008) {
        markDead(id, 'unreachable')
        return
      }
      const wasStable = Date.now() - (openedAt.current.get(ws) ?? 0) >= STABLE_MS
      const attempts = (wasStable ? 0 : (st?.attempts ?? 0)) + 1
      if (attempts > MAX_RETRY) {
        markDead(id, 'unreachable')
        return
      }
      const delay = Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_CAP_MS)
      if (st?.timer) clearTimeout(st.timer)
      const next: ConnState = { attempts, nextAt: Date.now() + delay, timer: null, stopped: false }
      next.timer = setTimeout(() => {
        next.timer = null
        connectRef.current(id)
      }, delay)
      connRef.current.set(id, next)
      updateSession(id, { ws: null, connecting: true })
    },
    [markDead, updateSession],
  )

  const connect = useCallback(
    (id: string) => {
      const existing = sessionsRef.current.find((s) => s.id === id)
      if (!existing) return
      if (existing.dead) return
      const st = connRef.current.get(id)
      if (st?.stopped) return
      if (st && Date.now() < st.nextAt) return

      if (
        existing.ws &&
        (existing.ws.readyState === WebSocket.OPEN ||
          existing.ws.readyState === WebSocket.CONNECTING)
      ) {
        return
      }

      updateSession(id, { connecting: true })

      const ws = new WebSocket(terminalWsUrl(id))

      const earlyData: string[] = []
      ws.onmessage = (ev: MessageEvent) => {
        const data = typeof ev.data === 'string' ? ev.data : ev.data.toString('utf8')
        earlyData.push(data)
      }
      ;(ws as WebSocket & { __earlyData?: string[] }).__earlyData = earlyData

      ws.onopen = () => {
        openedAt.current.set(ws, Date.now())
        updateSession(id, { ws, connecting: false })
      }

      ws.onclose = (ev: CloseEvent) => {
        handleSocketClosed(ws, id, ev?.code ?? 1006)
      }
    },
    [handleSocketClosed, updateSession],
  )
  connectRef.current = connect

  const disconnect = useCallback(
    (id: string) => {
      const session = sessionsRef.current.find((s) => s.id === id)
      if (session?.ws) {
        clearConn(id)
        closeSocket(session.ws)
        updateSession(id, { ws: null })
      }
    },
    [clearConn, closeSocket, updateSession],
  )

  const closeTerminal = useCallback(
    async (id: string): Promise<boolean> => {
      const session = sessionsRef.current.find((s) => s.id === id)
      setCloseError(null)

      try {
        await terminalAPI.kill(id)
      } catch (err) {
        if ((err as { status?: number } | null)?.status !== 404) {
          setCloseError(`关闭终端失败：${messageOf(err)}，该终端仍在后台运行`)
          return false
        }
      }

      clearConn(id)
      closeSocket(session?.ws ?? null)

      const tabId = session?.tabId
      const tabPanes = sessionsRef.current.filter((s) => s.tabId === tabId)
      const idx = tabPanes.findIndex((s) => s.id === id)
      const remainingInTab = tabPanes.length - 1

      setSessions((prev) => prev.filter((s) => s.id !== id))

      if (tabId && remainingInTab > 0) {
        setTabSplits((prev) => {
          const existing = prev[tabId]
          if (!existing) return prev
          const newSizes = existing.sizes.filter((_, i) => i !== idx)
          return {
            ...prev,
            [tabId]: { ...existing, sizes: reconcileSizes(newSizes, remainingInTab) },
          }
        })
      } else if (tabId) {
        setTabSplits((prev) => {
          const next = { ...prev }
          delete next[tabId]
          return next
        })
      }

      if (activePaneIdRef.current === id) {
        if (tabId && remainingInTab > 0) {
          const siblings = sessionsRef.current.filter((s) => s.tabId === tabId && s.id !== id)
          const last = siblings[siblings.length - 1]
          setActivePaneId(last ? last.id : null)
        } else {
          setActivePaneId(null)
          const otherTabs = sessionsRef.current.filter((s) => s.tabId !== tabId).map((s) => s.tabId)
          const uniqueTabs = [...new Set(otherTabs)]
          setActiveTabId(uniqueTabs.length > 0 ? (uniqueTabs[uniqueTabs.length - 1] ?? null) : null)
        }
      }
      return true
    },
    [clearConn, closeSocket],
  )

  const resize = useCallback(async (id: string, cols: number, rows: number) => {
    try {
      await terminalAPI.resize(id, cols, rows)
    } catch {}
  }, [])

  const getWebSocket = useCallback((id: string): WebSocket | null => {
    return sessionsRef.current.find((s) => s.id === id)?.ws ?? null
  }, [])

  const setSplitDirection = useCallback((tabId: string, direction: SplitDirection) => {
    setTabSplits((prev) => {
      const existing = prev[tabId] ?? { direction, sizes: [1] }
      return { ...prev, [tabId]: { ...existing, direction } }
    })
  }, [])

  const setPaneSizes = useCallback((tabId: string, sizes: number[]) => {
    setTabSplits((prev) => {
      const existing = prev[tabId] ?? { direction: 'horizontal' as SplitDirection, sizes }
      return { ...prev, [tabId]: { ...existing, sizes } }
    })
  }, [])

  const toggleOpen = useCallback(() => {
    setOpen((prev) => !prev)
    const next = !openRef.current
    storageSet(openKey(projectIdRef.current), String(next))
  }, [])

  const setHeightClamped = useCallback((h: number) => {
    const clamped = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, h))
    setHeight(clamped)
    storageSet(TERMINAL_HEIGHT_KEY, String(clamped))
  }, [])
  const runRestore = useCallback(
    async (pid: string) => {
      restoreGuard.invalidate()
      const gen = restoreGuard.token()
      const stale = () => restoreGuard.stale(gen)
      setRestoring(true)
      setRestoreError(null)
      restoreBrokenRef.current = false
      for (const s of sessionsRef.current) {
        clearConn(s.id)
        closeSocket(s.ws)
      }
      setSessions([])
      setTabSplits({})
      setActiveTabId(null)
      setActivePaneId(null)
      setOpen(loadOpen(pid))

      const persisted = loadPersistedState(pid)
      if (!persisted?.sessions.length) {
        if (!stale()) setRestoring(false)
        return
      }
      try {
        const { terminals } = await terminalAPI.list()
        if (stale()) return
        const liveIds = new Set(terminals.filter((t) => t.projectId === pid).map((t) => t.id))
        const restored = persisted.sessions
          .filter((ps) => liveIds.has(ps.id))
          .map((ps): TerminalSession | null => {
            const info = terminals.find((t) => t.id === ps.id)
            if (!info) return null
            return {
              ...info,
              ws: null,
              connecting: false,
              tabId: ps.tabId,
            }
          })
          .filter((s): s is TerminalSession => s !== null)
        if (restored.length === 0) {
          if (!stale()) setRestoring(false)
          return
        }
        const liveTabIds = new Set(restored.map((s) => s.tabId))
        const restoredSplits: Record<string, TabSplit> = {}
        for (const [tabId, split] of Object.entries(persisted.tabSplits)) {
          if (liveTabIds.has(tabId)) {
            const paneCount = restored.filter((s) => s.tabId === tabId).length
            restoredSplits[tabId] = {
              direction: split.direction,
              sizes: reconcileSizes(split.sizes, paneCount),
            }
          }
        }
        setSessions(restored)
        setTabSplits(restoredSplits)

        const validTabId =
          persisted.activeTabId && liveTabIds.has(persisted.activeTabId)
            ? persisted.activeTabId
            : (restored[0]?.tabId ?? null)
        const validPaneId =
          persisted.activePaneId && restored.some((s) => s.id === persisted.activePaneId)
            ? persisted.activePaneId
            : (restored.find((s) => s.tabId === validTabId)?.id ?? null)
        setActiveTabId(validTabId)
        setActivePaneId(validPaneId)
      } catch (err) {
        if (stale()) return
        restoreBrokenRef.current = true
        setRestoreError(messageOf(err))
      } finally {
        if (!stale()) setRestoring(false)
      }
    },
    [clearConn, closeSocket, restoreGuard.invalidate, restoreGuard.stale, restoreGuard.token],
  )

  useEffect(() => {
    void runRestore(projectId)
    return () => {
      restoreGuard.invalidate()
    }
  }, [projectId, runRestore, restoreGuard.invalidate])

  const retryRestore = useCallback(() => {
    void runRestore(projectIdRef.current)
  }, [runRestore])

  useEffect(() => {
    if (restoring) return
    if (restoreBrokenRef.current) return
    savePersistedState(
      {
        sessions: sessions.map((s) => ({ id: s.id, tabId: s.tabId })),
        tabSplits,
        activeTabId,
        activePaneId,
      },
      projectIdRef.current,
    )
  }, [restoring, sessions, tabSplits, activeTabId, activePaneId])

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      for (const st of connRef.current.values()) {
        if (st.timer) clearTimeout(st.timer)
      }
      connRef.current.clear()
      for (const s of sessionsRef.current) {
        closeSocket(s.ws)
      }
    }
  }, [closeSocket])

  return {
    sessions,
    tabs,
    activeTabId,
    activePaneId,
    height,
    open,
    restoring,
    restoreError,
    retryRestore,
    createError,
    clearCreateError,
    closeError,
    clearCloseError,
    setActiveTabId,
    setActivePaneId,
    createTerminal,
    splitTerminal,
    connect,
    markDead,
    disconnect,
    closeTerminal,
    resize,
    getWebSocket,
    setSplitDirection,
    setPaneSizes,
    toggleOpen,
    setHeight: setHeightClamped,
    minHeight: MIN_HEIGHT,
    maxHeight: MAX_HEIGHT,
    minPaneFlex: MIN_PANE_FLEX,
  }
}

export type UseTerminalReturn = ReturnType<typeof useTerminal>
