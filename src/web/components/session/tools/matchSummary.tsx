import { css } from '@linaria/core'
import type { ToolResult } from '@shared/types/tool.js'

const note = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  margin-bottom: 4px;
`

type MatchMeta = { count?: number; truncated?: boolean } | undefined

export function matchMeta(output?: ToolResult): MatchMeta {
  if (output?._tag !== 'success') return undefined
  return output.metadata as MatchMeta
}

export function MatchSummary({ output, noun }: { output?: ToolResult; noun: string }) {
  const meta = matchMeta(output)
  if (meta === undefined) return null
  const count = typeof meta.count === 'number' ? meta.count : undefined
  if (meta.truncated === true) {
    const head = count !== undefined ? `仅显示前 ${count} 条${noun}` : `${noun}仅显示部分`
    return (
      <div className={note} data-testid="tool-match-truncated">
        {`已截断：${head}，其余未随结果返回`}
      </div>
    )
  }
  if (count === 0) {
    return (
      <div className={note} data-testid="tool-match-empty">
        没有匹配
      </div>
    )
  }
  return null
}
