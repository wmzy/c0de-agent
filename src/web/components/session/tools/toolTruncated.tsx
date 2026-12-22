import { css } from '@linaria/core'
import type { ToolResult } from '@shared/types/tool.js'
import { outputPre } from '@/components/session/tools/CollapsiblePre.js'

const notice = css`
  font-size: 12px;
  line-height: 1.5;
  color: var(--haze-color-text-secondary);
  margin-bottom: 4px;
`

const pre = css`
  ${outputPre};
  overflow: auto;
  max-height: 400px;
`

export function ToolTruncated({ output }: { output?: ToolResult }) {
  if (output?._tag !== 'truncated') return null
  return (
    <div data-testid="tool-truncated">
      <div className={notice}>
        {`输出超过上限已截断${output.totalLines > 0 ? `（共 ${output.totalLines} 行）` : ''}——完整内容未随结果返回，下方为截断后的文本。`}
      </div>
      <pre data-testid="tool-truncated-text" className={pre}>
        {output.output}
      </pre>
    </div>
  )
}
