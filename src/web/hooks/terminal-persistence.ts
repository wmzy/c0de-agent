import { loadClampedNumber } from '@/utils/format.js'
import { parseStoredJson, storageGet, storageSet } from '@/utils/storage.js'

const TERMINAL_HEIGHT_KEY = 'c0de-agent:terminalHeight'
const DEFAULT_HEIGHT = 240
const MIN_HEIGHT = 100
const MAX_HEIGHT = 800

const openKey = (projectId: string) => `c0de-agent:terminalOpen:${projectId}`
const sessionsKey = (projectId: string) => `c0de-agent:terminalSessions:${projectId}`

interface PersistedTerminalState {
  sessions: Array<{ id: string; tabId: string }>
  tabSplits: Record<string, { direction: 'horizontal' | 'vertical'; sizes: number[] }>
  activeTabId: string | null
  activePaneId: string | null
}

const MIN_PANE_FLEX = 0.15

function loadHeight(): number {
  return loadClampedNumber(TERMINAL_HEIGHT_KEY, {
    min: MIN_HEIGHT,
    max: MAX_HEIGHT,
    fallback: DEFAULT_HEIGHT,
  })
}

function loadOpen(projectId: string): boolean {
  return storageGet(openKey(projectId)) === 'true'
}

function loadPersistedState(projectId: string): PersistedTerminalState | null {
  const raw = storageGet(sessionsKey(projectId))
  const parsed = parseStoredJson<PersistedTerminalState>(raw)
  if (!parsed?.sessions || !Array.isArray(parsed.sessions)) return null
  return parsed
}

function savePersistedState(state: PersistedTerminalState, projectId: string): void {
  storageSet(sessionsKey(projectId), JSON.stringify(state))
}

function reconcileSizes(sizes: number[], count: number): number[] {
  let arr: number[]
  if (sizes.length === count) {
    arr = sizes
  } else if (sizes.length > count) {
    arr = sizes.slice(0, count)
  } else {
    arr = [...sizes, ...Array(count - sizes.length).fill(1)]
  }
  const safe = arr.map((s) => (typeof s === 'number' && Number.isFinite(s) && s > 0 ? s : 1))
  const sum = safe.reduce((a, b) => a + b, 0)
  return safe.map((s) => (s * count) / sum)
}

export type { PersistedTerminalState }
export {
  DEFAULT_HEIGHT,
  loadHeight,
  loadOpen,
  loadPersistedState,
  MAX_HEIGHT,
  MIN_HEIGHT,
  MIN_PANE_FLEX,
  openKey,
  reconcileSizes,
  savePersistedState,
  sessionsKey,
  TERMINAL_HEIGHT_KEY,
}
