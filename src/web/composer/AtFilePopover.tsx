import { css } from '@linaria/core'
import { PopoverList, PopoverOption } from '@/composer/PopoverList.js'
import type { FileSearchResult } from '@/hooks/useFiles.js'
import type { AgentListItem } from '@/services/agent.js'

const agentLabel = css`
  color: var(--haze-color-primary, #4a9eff);
  font-weight: 600;
  font-size: 11px;
  display: block;
  margin-bottom: 2px;
`

type Props = {
  subagents: AgentListItem[]
  files: FileSearchResult[]
  activeIndex: number
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  onSelect: (entry: FileSearchResult) => void
  onAgentSelect: (name: string) => void
}

function AtFilePopover(props: Props) {
  const { subagents, files, activeIndex } = props
  return (
    <PopoverList
      itemCount={subagents.length + files.length}
      activeIndex={activeIndex}
      loading={props.loading}
      error={props.error ? `文件搜索失败：${props.error}` : null}
      onRetry={props.onRetry}
      loadingHint="搜索中…"
      testId="at-menu"
    >
      {subagents.map((a, i) => (
        <PopoverOption
          key={a.name}
          block
          active={i === activeIndex}
          onSelect={() => props.onAgentSelect(a.name)}
        >
          <span className={agentLabel}>@{a.name}</span>
          <span>{a.description}</span>
        </PopoverOption>
      ))}
      {files.map((f, i) => (
        <PopoverOption
          key={f.path}
          block
          active={subagents.length + i === activeIndex}
          onSelect={() => props.onSelect(f)}
        >
          {f.type === 'directory' ? `${f.path}/` : f.path}
        </PopoverOption>
      ))}
    </PopoverList>
  )
}

export { AtFilePopover }
