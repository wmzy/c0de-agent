import { css } from '@linaria/core'
import { ContentDiff } from '@/components/session/ContentDiff.js'
import { ToolError, toolErrorText } from '@/components/session/tools/toolError.js'
import {
  isRecord,
  resultText,
  str,
  type ToolViewProps,
} from '@/components/session/tools/toolShape.js'

type EditInput =
  { path: string; oldText: string; newText: string } | { path: string; patch: string }

type PatchHunk = { _tag: string; start: number; end: number; removed: string[]; added: string[] }

function wellFormedHunks(raw: unknown): PatchHunk[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((h): h is PatchHunk => {
    if (!isRecord(h)) return false
    return (
      typeof h.start === 'number' &&
      typeof h.end === 'number' &&
      Array.isArray(h.removed) &&
      h.removed.every((l) => typeof l === 'string') &&
      Array.isArray(h.added) &&
      h.added.every((l) => typeof l === 'string')
    )
  })
}

const out = css`
  margin: 4px 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--haze-color-surface-hover, rgba(127, 127, 127, 0.08));
  font-size: 13px;
  white-space: pre-wrap;
  word-break: break-word;
`

function hunksToDiff(hunks: PatchHunk[]): { oldText: string; newText: string } {
  const before: string[] = []
  const after: string[] = []
  for (const h of [...hunks].sort((a, b) => a.start - b.start)) {
    const mark = `@@ ${h.start}-${h.end} @@`
    before.push(mark, ...h.removed)
    after.push(mark, ...h.added)
  }
  return { oldText: before.join('\n'), newText: after.join('\n') }
}

export function EditToolView({ input, output, status }: ToolViewProps<EditInput>) {
  if (toolErrorText(output, status) !== null) {
    return <ToolError output={output} status={status} />
  }
  if (isRecord(input) && 'patch' in input && typeof input.patch === 'string') {
    const hunks =
      output?._tag === 'success'
        ? wellFormedHunks((output.metadata as { hunks?: unknown } | undefined)?.hunks)
        : []
    if (hunks.length > 0) {
      const diff = hunksToDiff(hunks)
      return <ContentDiff oldText={diff.oldText} newText={diff.newText} />
    }
    const text = resultText(output, '正在应用补丁…')
    return (
      <div className={out} data-testid="edit-hashline-output">
        {text}
      </div>
    )
  }
  const rec: Record<string, unknown> = isRecord(input) ? input : {}
  return <ContentDiff oldText={str(rec.oldText) ?? ''} newText={str(rec.newText) ?? ''} />
}
