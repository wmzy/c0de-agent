import { css } from '@linaria/core'
import { CodeBlock as HazeCodeBlock } from 'haze-ui'
import { CopyButton } from '@/components/CopyButton.js'
import { highlightCode } from '@/utils/highlight.js'

const wrap = css`
  position: relative;
  margin: 8px 0;
`

const copyBtn = css`
  position: absolute;
  right: 8px;
  bottom: 8px;
`

export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  return (
    <div className={wrap}>
      <HazeCodeBlock language={lang ?? 'text'} highlight={highlightCode}>
        {code}
      </HazeCodeBlock>
      <div className={copyBtn}>
        <CopyButton text={code} />
      </div>
    </div>
  )
}
