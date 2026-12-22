import { parseStoredJson, storageGet, storageSet } from '@/utils/storage.js'

const MAX_HISTORY = 100
const HISTORY_KEY = 'composer-history.v1'

function canNavigateHistoryAtCursor(
  direction: 'up' | 'down',
  text: string,
  cursor: number,
  inHistory = false,
): boolean {
  if (direction === 'up') {
    const lastNewlineBefore = text.lastIndexOf('\n', cursor - 1)
    return lastNewlineBefore === -1
  }
  if (!inHistory) return false
  const nextNewline = text.indexOf('\n', cursor)
  return nextNewline === -1
}

type HistoryNavResult = { entry: string; index: number } | { reset: true }

function navigatePromptHistory(input: {
  entries: string[]
  currentIndex: number
  direction: 'up' | 'down'
  draft: string
}): HistoryNavResult | null {
  const { entries, currentIndex, direction } = input
  if (entries.length === 0) return null

  if (direction === 'up') {
    const next = currentIndex === -1 ? 0 : Math.min(entries.length - 1, currentIndex + 1)
    return { entry: entries[next] ?? '', index: next }
  }
  if (currentIndex === -1) return null
  const next = currentIndex - 1
  if (next < 0) return { reset: true }
  return { entry: entries[next] ?? '', index: next }
}

function prependHistoryEntry(entries: string[], text: string, max = MAX_HISTORY): string[] {
  const trimmed = text.trim()
  if (!trimmed) return entries
  if (entries[0] === trimmed) return entries
  return [trimmed, ...entries].slice(0, max)
}

function loadHistory(): string[] {
  const raw = storageGet(HISTORY_KEY)
  const parsed = parseStoredJson<string[]>(raw)
  return Array.isArray(parsed) ? parsed : []
}

function saveHistory(entries: string[]): void {
  storageSet(HISTORY_KEY, JSON.stringify(entries.slice(0, MAX_HISTORY)))
}

export {
  canNavigateHistoryAtCursor,
  HISTORY_KEY,
  loadHistory,
  MAX_HISTORY,
  navigatePromptHistory,
  prependHistoryEntry,
  saveHistory,
}
