import { css } from '@linaria/core'
import { useEffect, useState } from 'react'
import type { SubagentInfo } from '@/hooks/chatState.js'

const panel = css`
  margin: 8px 12px 0;
  padding: 8px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const title = css`
  font-weight: 600;
  color: var(--haze-color-text);
`

const row = css`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
`

const meta = css`
  color: var(--haze-color-text-secondary);
  font-variant-numeric: tabular-nums;
`

const desc = css`
  color: var(--haze-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
`

const statusRunning = css`
  color: var(--haze-color-primary);
`

const statusCompleted = css`
  color: var(--haze-color-success, #2e7d32);
`

const statusFailed = css`
  color: var(--haze-color-danger);
`

function formatDuration(ms: number): string {
  const safe = Math.max(0, ms)
  if (safe < 60_000) return `${(safe / 1000).toFixed(1)}s`
  const minutes = Math.floor(safe / 60_000)
  const seconds = Math.floor((safe % 60_000) / 1000)
  return `${minutes}m${seconds}s`
}

const STATUS_LABEL: Record<SubagentInfo['status'], string> = {
  running: '运行中',
  completed: '已完成',
  failed: '失败',
}

const STATUS_CLASS: Record<SubagentInfo['status'], string> = {
  running: statusRunning,
  completed: statusCompleted,
  failed: statusFailed,
}

type Props = {
  subagents: SubagentInfo[]
}

function SubagentPanel({ subagents }: Props) {
  const [now, setNow] = useState(() => Date.now())
  const hasRunning = subagents.some((sub) => sub.status === 'running')
  useEffect(() => {
    if (!hasRunning) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [hasRunning])

  if (subagents.length === 0) return null
  return (
    <div className={panel} data-testid="subagent-panel">
      <div className={title}>子 agent（{subagents.length}）</div>
      {subagents.map((sub) => {
        const elapsedMs =
          sub.startedAt !== undefined
            ? (sub.status === 'running' ? now : (sub.endedAt ?? now)) - sub.startedAt
            : undefined
        return (
          <div key={sub.childId} className={row} data-testid="subagent-row">
            <span className={STATUS_CLASS[sub.status]}>{STATUS_LABEL[sub.status]}</span>
            <span>{sub.agentType}</span>
            {sub.description && sub.description !== sub.agentType ? (
              <span className={desc}>{sub.description}</span>
            ) : null}
            {sub.model ? <span className={meta}>{sub.model}</span> : null}
            {sub.currentTool ? <span className={meta}>工具：{sub.currentTool}</span> : null}
            {elapsedMs !== undefined ? (
              <span className={meta}>{formatDuration(elapsedMs)}</span>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

export { formatDuration, SubagentPanel }
