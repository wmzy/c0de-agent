import { css } from '@linaria/core'
import { Dialog as HazeDialog } from 'haze-ui'
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { disabledCss } from '@/styles/shared.js'

export type DialogProps = {
  open?: boolean
  onClose: () => void
  title?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  width?: string
  testId?: string
  closeDisabled?: boolean
}

export function useDialogDismiss(onClose: () => void, busy: boolean): () => void {
  return useCallback(() => {
    if (busy) return
    onClose()
  }, [onClose, busy])
}

const panel = css`
  position: relative;
  display: flex;
  flex-direction: column;
  max-height: 85dvh;
  overflow: hidden;
`

const header = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 44px 16px 20px;
  border-bottom: 1px solid var(--haze-color-border);
  font-size: 15px;
  font-weight: 600;
`

const closeButton = css`
  position: absolute;
  top: 10px;
  right: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 4px;
  background: none;
  color: var(--haze-color-text-secondary);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;

  &:hover:not(:disabled) {
    background: var(--haze-color-bg-subtle);
    color: var(--haze-color-text);
  }

  ${disabledCss}
`

const content = css`
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  padding: 16px 20px;
`

const footerBar = css`
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--haze-color-border);
`

const FOCUSABLE_IN_CONTENT = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function Dialog({
  open = true,
  onClose,
  title,
  children,
  footer,
  width,
  testId,
  closeDisabled = false,
}: DialogProps) {
  const panelWrapRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const panelElRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    panelElRef.current = panelWrapRef.current
    const active = document.activeElement
    if (!(active instanceof HTMLElement)) return
    if (panelWrapRef.current?.contains(active)) return
    triggerRef.current = active
  }, [open])

  useEffect(() => {
    if (!open) return
    return () => {
      const panel = panelElRef.current
      if (panel?.isConnected) return
      const el = triggerRef.current
      triggerRef.current = null
      panelElRef.current = null
      if (!el?.isConnected) return
      const cur = document.activeElement
      if (cur && cur !== document.body && !panel?.contains(cur)) return
      el.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open || !closeDisabled) return
    const el = panelWrapRef.current?.querySelector('dialog')
    if (!el) return
    const block = (e: Event) => {
      if (e.type === 'cancel' || e.target === el) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    el.addEventListener('cancel', block, true)
    el.addEventListener('click', block, true)
    return () => {
      el.removeEventListener('cancel', block, true)
      el.removeEventListener('click', block, true)
    }
  }, [open, closeDisabled])

  useEffect(() => {
    if (!open) return
    const first = contentRef.current?.querySelector<HTMLElement>(FOCUSABLE_IN_CONTENT)
    if (!first) return
    first.focus()
  }, [open])

  if (!open) return null
  return (
    <div
      ref={panelWrapRef}
      style={
        {
          '--haze-dialog-width': width ?? '480px',
          '--haze-dialog-padding': '0',
        } as React.CSSProperties
      }
    >
      <HazeDialog open onClose={onClose} title={title} classNames={{ root: panel, header }}>
        {title != null && (
          <button
            type="button"
            className={closeButton}
            onClick={onClose}
            aria-label="关闭"
            disabled={closeDisabled}
          >
            ✕
          </button>
        )}
        {children != null && (
          <div className={content} data-testid={testId} ref={contentRef}>
            {children}
          </div>
        )}
        {footer != null && <div className={footerBar}>{footer}</div>}
      </HazeDialog>
    </div>
  )
}
