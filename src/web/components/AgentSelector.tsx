import { LoadErrorNotice } from '@/components/LoadErrorNotice.js'
import { SyncedSelect } from '@/components/SyncedControls.js'
import type { AgentListItem } from '@/services/agent.js'
import { compactSelect, inputStyle } from '@/styles/tokens.js'
import { messageOf } from '@/utils/errors.js'

export function AgentSelector({
  value,
  onChange,
  agents,
  error,
  onRetry,
}: {
  value: string
  onChange: (name: string) => void
  agents: AgentListItem[]
  error?: unknown
  onRetry?: () => void
}) {
  if (error) {
    return (
      <LoadErrorNotice
        message={`agent 列表读取失败：${messageOf(error)}`}
        onRetry={onRetry}
        testId="agent-selector-load-error"
      />
    )
  }
  const primary = agents.filter((a) => a.mode !== 'subagent')
  return (
    <SyncedSelect
      className={`${inputStyle} ${compactSelect}`}
      value={value}
      onValuesChange={(v) => onChange(v as string)}
      aria-label="切换 agent"
      data-testid="agent-selector"
    >
      {primary.map((a) => (
        <option key={a.name} value={a.name}>
          {a.name}
        </option>
      ))}
    </SyncedSelect>
  )
}
