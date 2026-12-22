import { expandToggleBtn } from '@/styles/tokens.js'

export function ExpandToggle({ expanded, onClick }: { expanded: boolean; onClick: () => void }) {
  return (
    <button type="button" className={expandToggleBtn} onClick={onClick}>
      {expanded ? '收起' : '展开'}
    </button>
  )
}
