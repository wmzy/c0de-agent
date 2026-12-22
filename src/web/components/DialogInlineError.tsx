import { css } from '@linaria/core'
import type { ReactNode } from 'react'

const box = css`
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--haze-color-danger, #e5484d);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  color: var(--haze-color-danger, #e5484d);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
`

export function DialogInlineError({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className={box} role="alert" data-testid={testId}>
      {children}
    </div>
  )
}
