import { css } from '@linaria/core'
import { outputPre } from '@/components/session/tools/CollapsiblePre.js'
import { ToolError, toolErrorText } from '@/components/session/tools/toolError.js'
import {
  isRecord,
  resultText,
  str,
  type ToolViewProps,
} from '@/components/session/tools/toolShape.js'
import { WorkflowGraph, type WorkflowNode } from '@/components/session/WorkflowGraph.js'

const wrapper = css`
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const metaLabel = css`
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const pre = css`
  ${outputPre};
  overflow: auto;
  max-height: 300px;
`

type TaskToolInput = {
  subagent_type?: string
  prompt?: string
  description?: string
  context?: string
  tasks?: Array<{ assignment?: string; description?: string; role?: string; prompt?: string }>
}

type SubtaskStatus = { index: number; status: 'completed' | 'failed' | 'running' }

export function TaskToolView({ input, output, status }: ToolViewProps) {
  const inp = (input ?? {}) as TaskToolInput
  const agentType = str(inp.subagent_type) ?? 'general'

  const meta = (output as { metadata?: { subtasks?: unknown } } | undefined)?.metadata
  const byIndex = new Map<number, SubtaskStatus['status']>()
  if (Array.isArray(meta?.subtasks)) {
    for (const s of meta.subtasks) {
      if (
        isRecord(s) &&
        typeof s.index === 'number' &&
        (s.status === 'completed' || s.status === 'failed' || s.status === 'running')
      ) {
        byIndex.set(s.index, s.status)
      }
    }
  }
  const nodeStatus = (i: number): WorkflowNode['status'] => byIndex.get(i) ?? mapStatus(status)

  const nodes: WorkflowNode[] = []

  if (Array.isArray(inp.tasks) && inp.tasks.length > 0) {
    for (let i = 0; i < inp.tasks.length; i++) {
      const task = inp.tasks[i]
      if (!isRecord(task)) continue
      nodes.push({
        id: `task-${i}`,
        agentType,
        label: str(task.description) ?? str(task.role) ?? `Task ${i + 1}`,
        status: nodeStatus(i),
      })
    }
  } else if (str(inp.prompt)) {
    nodes.push({
      id: 'task-0',
      agentType,
      label: str(inp.description) ?? (str(inp.prompt) as string).slice(0, 60),
      status: nodeStatus(0),
    })
  }

  const errorText = toolErrorText(output, status)
  const text = resultText(output)

  return (
    <div className={wrapper} data-testid="task-tool-view">
      {str(inp.context) && (
        <details>
          <summary className={metaLabel}>Shared Context</summary>
          <pre className={pre}>{str(inp.context)}</pre>
        </details>
      )}
      {nodes.length > 0 && (
        <WorkflowGraph nodes={nodes} rootLabel={agentType} rootStatus={mapStatus(status)} />
      )}
      {errorText !== null ? (
        <ToolError output={output} status={status} />
      ) : (
        text && (
          <div>
            <div className={metaLabel}>Output</div>
            <pre className={pre} data-testid="task-output">
              {text}
            </pre>
          </div>
        )
      )}
    </div>
  )
}

function mapStatus(toolStatus: string): WorkflowNode['status'] {
  switch (toolStatus) {
    case 'running':
      return 'running'
    case 'completed':
      return 'completed'
    case 'error':
      return 'failed'
    default:
      return 'pending'
  }
}
