import { css } from '@linaria/core'
import type { ToolResult } from '@shared/types/tool.js'
import { CollapsiblePre, outputPre } from '@/components/session/tools/CollapsiblePre.js'
import { ToolError, toolErrorText } from '@/components/session/tools/toolError.js'
import { resultText } from '@/components/session/tools/toolShape.js'

const pre = css`
  ${outputPre};
  overflow: auto;
  max-height: 400px;
`

function flatten(obj: unknown, prefix = ''): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = []
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        out.push(...flatten(v, key))
      } else {
        out.push([key, v])
      }
    }
  } else {
    out.push([prefix || '(value)', obj])
  }
  return out
}

export function FallbackToolView({
  input,
  output,
  status,
}: {
  tool: string
  input: unknown
  output?: ToolResult
  status?: string
}) {
  const pairs = flatten(input ?? {}).filter(([k]) => k !== '_parseError' && k !== '_raw')
  const errorText = toolErrorText(output, status)
  const text = resultText(output)
  return (
    <div>
      {pairs.length > 0 && (
        <pre className={pre} data-testid="fallback-args">
          {pairs
            .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
            .join('\n')}
        </pre>
      )}
      {errorText !== null ? (
        <ToolError output={output} status={status} />
      ) : (
        text && <CollapsiblePre testId="fallback-output">{text}</CollapsiblePre>
      )}
    </div>
  )
}
