import type { ReactNode } from 'react'
import { useState } from 'react'

export function CollapseArrow({ open, className }: { open: boolean; className?: string }) {
  return (
    <span className={className} aria-hidden="true">
      {open ? '▾' : '▸'}
    </span>
  )
}

type CollapsibleProps = {
  header: ReactNode
  children: ReactNode
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  keepMounted?: boolean
  headerClassName?: string
  testId?: string
  bodyClassName?: string
  bodyTestId?: string
}

export function Collapsible({
  header,
  children,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  keepMounted = false,
  headerClassName,
  testId,
  bodyClassName,
  bodyTestId,
}: CollapsibleProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  const open = openProp ?? internalOpen
  const toggle = () => {
    const next = !open
    if (openProp === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }
  return (
    <>
      <button
        type="button"
        className={headerClassName}
        onClick={toggle}
        aria-expanded={open}
        data-testid={testId}
      >
        <CollapseArrow open={open} />
        {header}
      </button>
      {keepMounted ? (
        <div className={bodyClassName} data-collapsed={!open || undefined} data-testid={bodyTestId}>
          {children}
        </div>
      ) : open ? (
        <div className={bodyClassName} data-testid={bodyTestId}>
          {children}
        </div>
      ) : null}
    </>
  )
}
