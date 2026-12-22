import { css } from '@linaria/core'
import { type RefObject, useCallback, useEffect, useState } from 'react'
import { ellipsisCss } from '@/styles/shared.js'

export type StickyUser = { id: string; text: string }

const STICKY_H = 36

const placeholder = css`
  position: sticky;
  top: 0;
  z-index: 5;
  min-height: ${STICKY_H}px;
`

const bar = css`
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: ${STICKY_H}px;
  padding: 0 6px;
  background: var(--haze-color-bg-subtle);
  border-bottom: 1px solid var(--haze-color-border);
  border-radius: 0 0 6px 6px;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
`

const jump = css`
  ${ellipsisCss}
  flex: 1;
  text-align: left;
  background: transparent;
  border: none;
  cursor: pointer;
  font-size: 12px;
  line-height: 1.4;
  color: var(--haze-color-text);
  padding: 4px 2px;
`

const nav = css`
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg);
  color: var(--haze-color-text-secondary);
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  padding: 0;

  &:hover:not(:disabled) {
    color: var(--haze-color-text);
    border-color: var(--haze-color-primary);
  }

  &:disabled {
    opacity: 0.35;
    cursor: default;
  }
`

export function StickyUserMessage({
  containerRef,
  messages,
}: {
  containerRef: RefObject<HTMLDivElement | null>
  messages: StickyUser[]
}) {
  const [active, setActive] = useState<{ idx: number; id: string; renderedCount: number } | null>(
    null,
  )

  const userEls = useCallback((): HTMLElement[] => {
    const container = containerRef.current
    if (!container) return []
    return Array.from(container.querySelectorAll<HTMLElement>('[data-role="user"]'))
  }, [containerRef])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let raf = 0
    const update = () => {
      raf = 0
      const els = userEls()
      if (els.length === 0) {
        setActive(null)
        return
      }
      const top = container.getBoundingClientRect().top
      let idx = -1
      for (let i = 0; i < els.length; i++) {
        const el = els[i]
        if (!el) break
        if (el.getBoundingClientRect().top < top + STICKY_H + 1) idx = i
        else break
      }
      const id = idx >= 0 ? (els[idx]?.dataset.msgId ?? '') : ''
      setActive(id ? { idx, id, renderedCount: els.length } : null)
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    const mo = new MutationObserver(onScroll)
    mo.observe(container, { childList: true, subtree: true })
    update()
    return () => {
      container.removeEventListener('scroll', onScroll)
      mo.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [containerRef, userEls])

  const scrollToIndex = useCallback(
    (i: number) => {
      const container = containerRef.current
      if (!container) return
      const el = userEls()[i]
      if (!el) return
      const cRect = container.getBoundingClientRect()
      const eRect = el.getBoundingClientRect()
      container.scrollBy({ top: eRect.top - cRect.top - STICKY_H, behavior: 'smooth' })
    },
    [containerRef, userEls],
  )

  const msg = active ? messages.find((m) => m.id === active.id) : undefined

  return (
    <div className={placeholder} data-testid="sticky-user-placeholder">
      {msg && active && (
        <div className={bar} data-testid="sticky-user">
          <button
            type="button"
            className={nav}
            onClick={() => scrollToIndex(active.idx - 1)}
            disabled={active.idx <= 0}
            aria-label="上一条用户消息"
            data-testid="sticky-user-prev"
          >
            ↑
          </button>
          <button
            type="button"
            className={jump}
            onClick={() => scrollToIndex(active.idx)}
            title={msg.text}
            data-testid="sticky-user-jump"
          >
            {msg.text || '(空消息)'}
          </button>
          <button
            type="button"
            className={nav}
            onClick={() => scrollToIndex(active.idx + 1)}
            disabled={active.idx >= active.renderedCount - 1}
            aria-label="下一条用户消息"
            data-testid="sticky-user-next"
          >
            ↓
          </button>
        </div>
      )}
    </div>
  )
}
