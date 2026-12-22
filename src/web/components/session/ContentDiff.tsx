import { css } from '@linaria/core'
import { DiffViewer } from 'haze-ui'
import { ExpandToggle } from '@/components/session/ExpandToggle.js'
import { useOverflow } from '@/components/session/hooks/useOverflow.js'

const wrap = css`
  margin: 4px 0;
  border-radius: 6px;
  overflow: auto;
  font-size: 13px;
  max-height: 400px;
`

const collapsed = css`
  max-height: 200px;
  overflow: hidden;
  /* 折叠边缘遮罩淡出，与 AssistantTextBlock 同口径 */
  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 2.4em), transparent);
  mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 2.4em), transparent);
`

export function ContentDiff({ oldText, newText }: { oldText: string; newText: string }) {
  const stripTrailing = (s: string) => (s.endsWith('\n') ? s.slice(0, -1) : s)
  const { ref, overflowing, expanded, toggle } = useOverflow(200)
  const showToggle = overflowing && !expanded
  return (
    <div data-testid="diff-wrap">
      <div ref={ref} className={showToggle ? collapsed : ''}>
        <div className={wrap} data-testid="diff">
          <DiffViewer oldValue={stripTrailing(oldText)} newValue={stripTrailing(newText)} />
        </div>
      </div>
      {overflowing && <ExpandToggle expanded={expanded} onClick={toggle} />}
    </div>
  )
}
