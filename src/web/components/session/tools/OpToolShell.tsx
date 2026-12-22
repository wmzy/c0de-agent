import { css } from '@linaria/core'
import type { ToolResult } from '@shared/types/tool.js'
import type { ReactNode } from 'react'
import { ToolError } from '@/components/session/tools/toolError.js'
import { ToolTruncated } from '@/components/session/tools/toolTruncated.js'
import { str } from '@/components/session/utils/shapes.js'

const opLabel = css`
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  color: var(--haze-color-primary);
  background: color-mix(in srgb, var(--haze-color-primary) 10%, transparent);
  padding: 1px 6px;
  border-radius: 3px;
  margin-bottom: 6px;
`

export const empty = css`
  color: var(--haze-color-text-secondary);
  font-size: 13px;
  font-style: italic;
`

export function OpToolShell({
  tool,
  input,
  output,
  status,
  opPrefix = '',
  runningText,
  children,
}: {
  tool: string
  input: unknown
  output?: ToolResult
  status: string
  opPrefix?: string
  runningText: string
  children: (op: string) => ReactNode
}) {
  const i = (input ?? {}) as { op?: unknown }
  const op = str(i.op) ?? 'view'
  const label = `${opPrefix}${op}`

  if (output?._tag === 'error' || status === 'error') {
    return (
      <div>
        <span className={opLabel}>{label}</span>
        <ToolError output={output} status={status} />
      </div>
    )
  }

  if (output?._tag === 'truncated') {
    return (
      <div>
        <span className={opLabel}>{label}</span>
        <ToolTruncated output={output} />
      </div>
    )
  }

  if (output === undefined) {
    return (
      <div>
        <span className={opLabel}>{label}</span>
        <div className={empty} data-testid={`${tool}-running`}>
          {runningText}
        </div>
      </div>
    )
  }

  return (
    <div>
      <span className={opLabel}>{label}</span>
      {children(op)}
    </div>
  )
}
