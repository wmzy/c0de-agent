export interface SettingsSticky {
  toolbar: number
  toc: number
}

export function stickyTotal(s: SettingsSticky): number {
  return s.toolbar + s.toc
}

export const GAP = 8

export function measureToc(): number {
  const el = document.querySelector('[data-testid="settings-toc"]')
  return el ? Math.round(el.getBoundingClientRect().height) : 0
}

export function measureToolbar(): number {
  const el = document.querySelector('[data-testid="settings-toolbar"]')
  return el ? Math.round(el.getBoundingClientRect().height) : 0
}

export function measureSettingsSticky(): SettingsSticky {
  return { toolbar: measureToolbar(), toc: measureToc() }
}

const tocListeners = new Set<() => void>()

export function onTocReady(fn: () => void): () => void {
  tocListeners.add(fn)
  return () => {
    tocListeners.delete(fn)
  }
}

export function notifyTocReady(): void {
  for (const fn of tocListeners) fn()
}

const LINE_HEIGHT = 16

export function horizontalWheelTarget(
  bar: { scrollLeft: number; scrollWidth: number; clientWidth: number },
  e: { deltaX: number; deltaY: number; deltaMode?: number },
): number | null {
  const max = bar.scrollWidth - bar.clientWidth
  if (max <= 1) return null
  const scale = e.deltaMode === 1 ? LINE_HEIGHT : e.deltaMode === 2 ? bar.clientWidth : 1
  const dx = e.deltaX * scale
  const dy = e.deltaY * scale
  const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy
  if (delta === 0) return null
  if (delta < 0 && bar.scrollLeft <= 0) return null
  if (delta > 0 && bar.scrollLeft >= max) return null
  return Math.max(0, Math.min(max, bar.scrollLeft + delta))
}

export function scrollSettingsSectionIntoView(target: HTMLElement): void {
  const scroller = target.closest('main') as HTMLElement | null
  const { toolbar, toc } = measureSettingsSticky()
  const line = (scroller?.getBoundingClientRect().top ?? 0) + toolbar + toc + GAP
  const delta = target.getBoundingClientRect().top - line
  if (scroller) scroller.scrollTop += delta
  else window.scrollBy({ top: delta })
}
