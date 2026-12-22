import { css } from '@linaria/core'
import { type ReactNode, useRef } from 'react'
import { PopoverError } from '@/composer/PopoverError.js'
import { usePopoverScroll } from '@/composer/usePopoverScroll.js'

const popover = css`
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  background: var(--haze-color-bg);
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  box-shadow: var(--haze-shadow-md);
  max-height: 240px;
  overflow: auto;
  z-index: 10;
`

export const popoverItem = css`
  display: flex;
  flex-direction: column;
  width: 100%;
  text-align: left;
  padding: 8px 12px;
  cursor: pointer;
  background: none;
  border: none;
  color: var(--haze-color-text);
  &:hover,
  &.active {
    background: var(--haze-color-bg-subtle);
  }
`

export const popoverItemBlock = css`
  display: block;
  width: 100%;
  text-align: left;
  padding: 8px 12px;
  cursor: pointer;
  background: none;
  border: none;
  color: var(--haze-color-text);
  font-size: 13px;
  &:hover,
  &.active {
    background: var(--haze-color-bg-subtle);
  }
`

export function PopoverOption({
  active,
  onSelect,
  block,
  children,
}: {
  active: boolean
  onSelect: () => void
  block?: boolean
  children: ReactNode
}) {
  return (
    <button
      role="option"
      aria-selected={active}
      className={`${block ? popoverItemBlock : popoverItem} ${active ? 'active' : ''}`}
      onClick={onSelect}
      type="button"
    >
      {children}
    </button>
  )
}

const hint = css`
  padding: 8px 12px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

type Props = {
  itemCount: number
  activeIndex: number
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  loadingHint: string
  testId: string
  children: ReactNode
}

function PopoverList(props: Props) {
  const listRef = useRef<HTMLDivElement>(null)
  usePopoverScroll(listRef, props.activeIndex, props.itemCount > 0)
  if (props.itemCount === 0) {
    if (props.error) {
      return (
        <div className={popover} data-testid={`${props.testId}-error`}>
          <PopoverError message={props.error} onRetry={props.onRetry} />
        </div>
      )
    }
    if (!props.loading) return null
    return (
      <div className={popover} role="status" data-testid={`${props.testId}-loading`}>
        <div className={hint}>{props.loadingHint}</div>
      </div>
    )
  }
  return (
    <div
      ref={listRef}
      className={popover}
      role="listbox"
      data-testid={props.testId}
      onMouseDown={(e) => e.preventDefault()}
    >
      {props.children}
    </div>
  )
}

export { PopoverList }
