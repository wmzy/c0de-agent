import { css } from '@linaria/core'
import type { ReactNode } from 'react'
import { ExpandToggle } from '@/components/session/ExpandToggle.js'
import { useOverflow } from '@/components/session/hooks/useOverflow.js'

export const outputPre = css`
  margin: 0;
  padding: 8px;
  background: var(--haze-color-bg-muted);
  border-radius: 6px;
  font-size: 13px;
  white-space: pre-wrap;
  word-break: break-word;
`

const collapsedWindow = css`
  overflow: hidden;
`

const expandedWindow = css`
  overflow: auto;
`

export function CollapsiblePre({
  children,
  collapsedHeight = 200,
  expandedHeight = 400,
  testId,
  preClassName,
}: {
  children: ReactNode
  collapsedHeight?: number
  expandedHeight?: number
  testId?: string
  preClassName?: string
}) {
  const { ref, overflowing, expanded, toggle } = useOverflow(collapsedHeight)
  return (
    <div>
      <div
        ref={ref}
        className={expanded ? expandedWindow : collapsedWindow}
        style={{ maxHeight: expanded ? expandedHeight : collapsedHeight }}
      >
        {typeof children === 'string' ? (
          <pre
            data-testid={testId}
            className={preClassName ? `${outputPre} ${preClassName}` : outputPre}
          >
            {children}
          </pre>
        ) : (
          children
        )}
      </div>
      {overflowing && <ExpandToggle expanded={expanded} onClick={toggle} />}
    </div>
  )
}
