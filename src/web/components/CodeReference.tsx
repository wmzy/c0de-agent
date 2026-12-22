import { css } from '@linaria/core'
import { useMatched } from '@native-router/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { CodeBlock } from '@/components/CodeBlock.js'
import { Collapsible } from '@/components/Collapsible.js'
import { LoadErrorNotice } from '@/components/LoadErrorNotice.js'
import { fileQueryOptions } from '@/services/file.js'
import { messageOf } from '@/utils/errors.js'
import { extOf, parseCodeReference } from '@/utils/format.js'

const chip = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 2px 0;
  padding: 2px 8px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  font-size: 12px;
  background: var(--haze-color-bg-subtle);
  cursor: pointer;
  font-family: var(--haze-font-mono, monospace);
`
const expanded = css`
  margin: 8px 0;
  border-left: 3px solid var(--haze-color-primary);
`
const err = css`
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

export function CodeReference({ token }: { token: string }) {
  const ref = parseCodeReference(token)
  const [open, setOpen] = useState(false)
  const matched = useMatched()
  const projectId = matched?.params.projectId
  const filePath = ref?._tag === 'file' ? ref.path : '__no_file__'
  const q = useQuery({
    ...fileQueryOptions(filePath, projectId),
    enabled: open && ref?._tag === 'file',
  })

  if (!ref) return <>{token}</>

  if (ref._tag === 'message') {
    return (
      <span className={chip} data-testid="code-ref-message">
        @[{ref.messageId}:{ref.blockIndex}]
      </span>
    )
  }

  const label = `${ref.path}:${ref.startLine}${ref.endLine !== ref.startLine ? `-${ref.endLine}` : ''}`

  return (
    <div>
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        header={label}
        headerClassName={chip}
        testId="code-ref-toggle"
        bodyClassName={expanded}
        bodyTestId="code-ref-body"
      >
        {q.isLoading && <span className={err}>加载中…</span>}
        {q.error ? (
          <LoadErrorNotice
            message={`读取失败：${messageOf(q.error)}`}
            onRetry={() => void q.refetch()}
            tone="secondary"
            testId="code-ref-error"
          />
        ) : null}
        {q.data && (
          <CodeBlock
            code={sliceLines(q.data.content, ref.startLine, ref.endLine)}
            lang={extOf(ref.path)}
          />
        )}
      </Collapsible>
    </div>
  )
}

function sliceLines(src: string, start: number, end: number) {
  const lines = src.split('\n')
  return lines.slice(Math.max(0, start - 1), end).join('\n')
}
