import { css } from '@linaria/core'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  GAP,
  horizontalWheelTarget,
  measureSettingsSticky,
  notifyTocReady,
  type SettingsSticky,
  scrollSettingsSectionIntoView,
  stickyTotal,
} from '@/components/settings/sectionScroll.js'
import { MOBILE } from '@/styles/breakpoints.js'

const tocBar = css`
  position: sticky;
  z-index: 9;
  display: flex;
  gap: 6px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg);
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
  ${MOBILE} {
    padding: 6px 12px;
  }
`

const tocChip = css`
  flex-shrink: 0;
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 999px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  /* 当前所在分区：primary 描边 + primary 文字 + 淡底，与未激活双重区分 */
  &[aria-current='true'] {
    border-color: var(--haze-color-primary);
    /* 走 primary-on-tint：蓝字压在「自身色相的 8% 淡底」上时对比度比白底更低，
       实测亮色主题 4.32:1（axe color-contrast serious，12px 文字需 4.5）。
       该 token 已按主题调过：亮色压暗到 0.535（淡底上 4.56），暗色沿用原值。 */
    color: var(--c0de-primary-on-tint, var(--haze-color-primary));
    background: color-mix(in srgb, var(--haze-color-primary) 8%, var(--haze-color-bg));
  }
`

const FADE = 24

function edgeMask(start: boolean, end: boolean): string | undefined {
  if (!start && !end) return undefined
  if (start && end) {
    return `linear-gradient(to right, transparent 0, #000 ${FADE}px, #000 calc(100% - ${FADE}px), transparent 100%)`
  }
  return start
    ? `linear-gradient(to right, transparent 0, #000 ${FADE}px)`
    : `linear-gradient(to left, transparent 0, #000 ${FADE}px)`
}

function sectionId(index: number, title: string): string {
  return `section-${index}-${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}`
}

export function SettingsToc() {
  const [items, setItems] = useState<{ id: string; title: string }[]>([])
  const [active, setActive] = useState<string | null>(null)
  const barRef = useRef<HTMLElement>(null)
  const [sticky, setSticky] = useState<SettingsSticky>({ toolbar: 0, toc: 0 })
  const [edges, setEdges] = useState({ start: false, end: false })

  useEffect(() => {
    const root = document.querySelector('[data-testid="settings-form"]')
    if (!root) return
    const scan = () => {
      const headings = [...root.querySelectorAll('h2')].filter((h) => h.textContent?.trim())
      const next = headings.map((h, i) => {
        const title = (h.textContent ?? '').trim()
        const id = sectionId(i, title)
        h.id ||= id
        return { id, title }
      })
      setItems((prev) => {
        if (prev.length === next.length && prev.every((p, i) => p.id === next[i]?.id)) return prev
        return next
      })
    }
    scan()
    const mo = new MutationObserver(scan)
    mo.observe(root, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (items.length === 0) return
    const measure = () => {
      setSticky(measureSettingsSticky())
      notifyTocReady()
    }
    measure()
    const ro = new ResizeObserver(measure)
    const toolbar = document.querySelector('[data-testid="settings-toolbar"]')
    if (toolbar) ro.observe(toolbar)
    if (barRef.current) ro.observe(barRef.current)
    return () => ro.disconnect()
  }, [items])

  useEffect(() => {
    if (items.length === 0) return
    const scroller = document.querySelector('.haze-Workbench__editor')
    if (!scroller) return

    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
          const last = items[items.length - 1]
          if (last) setActive(last.id)
          return
        }
        const line = scroller.getBoundingClientRect().top + stickyTotal(sticky) + GAP
        let current = items[0]?.id
        if (!current) return
        for (const { id } of items) {
          const el = document.getElementById(id)
          if (el && el.getBoundingClientRect().top <= line) current = id
        }
        setActive(current)
      })
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', onScroll)
    }
  }, [items, sticky])

  // biome-ignore lint/correctness/useExhaustiveDependencies: items 仅作重测触发
  useEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const measure = () => {
      const max = bar.scrollWidth - bar.clientWidth
      setEdges({ start: bar.scrollLeft > 1, end: max > 1 && bar.scrollLeft < max - 1 })
    }
    measure()
    bar.addEventListener('scroll', measure, { passive: true })
    const ro = new ResizeObserver(measure)
    ro.observe(bar)
    return () => {
      bar.removeEventListener('scroll', measure)
      ro.disconnect()
    }
  }, [items])

  // biome-ignore lint/correctness/useExhaustiveDependencies: items 仅作目录行挂载后的重挂触发
  useEffect(() => {
    const bar = barRef.current
    if (!bar) return
    const onWheel = (e: WheelEvent) => {
      const next = horizontalWheelTarget(bar, e)
      if (next === null) return
      e.preventDefault()
      bar.scrollLeft = next
    }
    bar.addEventListener('wheel', onWheel, { passive: false })
    return () => bar.removeEventListener('wheel', onWheel)
  }, [items])

  useEffect(() => {
    const bar = barRef.current
    if (!bar || !active) return
    const chip = bar.querySelector<HTMLElement>('[aria-current="true"]')
    if (!chip) return
    const barRect = bar.getBoundingClientRect()
    const chipRect = chip.getBoundingClientRect()
    const pad = FADE + 4
    if (chipRect.left < barRect.left + pad) {
      bar.scrollLeft -= barRect.left + pad - chipRect.left
    } else if (chipRect.right > barRect.right - pad) {
      bar.scrollLeft += chipRect.right - (barRect.right - pad)
    }
  }, [active])

  const jump = useCallback((id: string) => {
    const target = document.getElementById(id)
    if (!target) return
    scrollSettingsSectionIntoView(target)
    setActive(id)
  }, [])

  if (items.length === 0) return null

  const mask = edgeMask(edges.start, edges.end)

  return (
    <nav
      ref={barRef}
      className={tocBar}
      style={{ top: sticky.toolbar, maskImage: mask, WebkitMaskImage: mask }}
      data-testid="settings-toc"
      aria-label="设置分区导航"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={tocChip}
          aria-current={active === item.id ? 'true' : undefined}
          onClick={() => jump(item.id)}
          data-testid={`settings-toc-${item.id}`}
        >
          {item.title}
        </button>
      ))}
    </nav>
  )
}
