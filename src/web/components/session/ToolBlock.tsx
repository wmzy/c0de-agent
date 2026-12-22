import { css } from '@linaria/core'
import { type KeyboardEvent, memo, type ReactNode, useEffect, useState } from 'react'
import { CollapseArrow } from '@/components/Collapsible.js'
import { FilePathLink } from '@/components/FilePathLink.js'
import { BashToolView } from '@/components/session/tools/BashToolView.js'
import { EditToolView } from '@/components/session/tools/EditToolView.js'
import { FallbackToolView } from '@/components/session/tools/FallbackToolView.js'
import { KanbanToolView } from '@/components/session/tools/KanbanToolView.js'
import { PatternToolView } from '@/components/session/tools/PatternToolView.js'
import { ReadToolView } from '@/components/session/tools/ReadToolView.js'
import { TaskToolView } from '@/components/session/tools/TaskToolView.js'
import { TodoToolView } from '@/components/session/tools/TodoToolView.js'
import { toolInlineErrorText } from '@/components/session/tools/toolError.js'
import { WriteToolView } from '@/components/session/tools/WriteToolView.js'
import type { RenderBlock } from '@/components/session/utils/normalizeParts.js'
import { toolSummary } from '@/components/session/utils/toolSummary.js'
import { ellipsisCss } from '@/styles/shared.js'

type ToolRenderBlock = Extract<RenderBlock, { type: 'tool' }>

const STATUS_ICON: Record<ToolRenderBlock['status'], string> = {
  running: '⏳',
  completed: '✓',
  error: '✗',
  paused: '🔒',
}

const STATUS_LABEL: Record<ToolRenderBlock['status'], string> = {
  running: '执行中',
  completed: '执行成功',
  error: '执行失败',
  paused: '等待权限确认',
}
const INLINE_ERROR_LABEL = '操作未生效'

const wrap = css`
  display: flex;
  flex-direction: column;
`

const header = css`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  cursor: pointer;
  font-size: 13px;
  color: var(--haze-color-text-secondary);
  background: transparent;
  border: none;
  width: 100%;
  text-align: left;
`

const headerCompact = css`
  padding-top: 1px;
  padding-bottom: 1px;
`

const icon = css`
  width: 14px;
  flex-shrink: 0;
  text-align: center;
`

const summary = css`
  ${ellipsisCss}
  flex: 1;
  color: var(--haze-color-text);
`

const arrow = css`
  flex-shrink: 0;
  color: var(--haze-color-text-secondary);
`

const permissionPending = css`
  font-size: 13px;
  color: var(--haze-color-warning);
`

const body = css`
  margin-top: 2px;
`

export const ToolBlock = memo(function ToolBlock({
  block,
  forceExpand,
  compact,
}: {
  block: ToolRenderBlock
  forceExpand?: boolean
  compact?: boolean
}) {
  const { tool, input, output, status: st } = block

  const inlineError = toolInlineErrorText(output, tool)
  const [expanded, setExpanded] = useState(st !== 'completed' || inlineError !== null)
  const [autoCollapsed, setAutoCollapsed] = useState(false)

  useEffect(() => {
    if (st === 'completed' && inlineError === null && !autoCollapsed) {
      setExpanded(false)
      setAutoCollapsed(true)
    }
  }, [st, autoCollapsed, inlineError])

  const toggle = () => setExpanded((v) => !v)
  const onHeaderKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      toggle()
    }
  }

  const isExpanded = forceExpand || expanded

  const inlineFailed = inlineError !== null && st === 'completed'

  return (
    <div className={wrap}>
      {/* biome-ignore lint/a11y/useSemanticElements: header 内嵌 FilePathLink(<button>)，HTML 禁止 button 嵌 button，必须用 div+role */}
      <div
        role="button"
        tabIndex={0}
        className={`${header} ${compact ? headerCompact : ''}`}
        data-testid="tool-header"
        data-expanded={isExpanded}
        aria-expanded={isExpanded}
        onClick={toggle}
        onKeyDown={onHeaderKeyDown}
      >
        <span
          className={icon}
          data-testid="tool-status"
          data-status={st}
          data-severity={inlineError !== null ? 'error' : undefined}
          role="img"
          aria-label={inlineFailed ? INLINE_ERROR_LABEL : STATUS_LABEL[st]}
        >
          {inlineFailed ? '⚠' : STATUS_ICON[st]}
        </span>
        <span className={summary} data-testid="tool-summary">
          {tool}
          {renderHeaderSummary(tool, input)}
        </span>
        <CollapseArrow open={isExpanded} className={arrow} />
      </div>
      {isExpanded && st === 'paused' ? (
        <div className={`${body} ${permissionPending}`} data-testid="tool-body">
          等待权限确认
        </div>
      ) : isExpanded ? (
        <div className={body} data-testid="tool-body">
          {renderTool(tool, input, output, st)}
        </div>
      ) : null}
    </div>
  )
})

function renderTool(
  tool: string,
  input: unknown,
  output: ToolRenderBlock['output'],
  status: string,
) {
  switch (tool) {
    case 'read':
      return <ReadToolView input={(input ?? {}) as never} output={output} status={status} />
    case 'write':
      return <WriteToolView input={(input ?? {}) as never} output={output} status={status} />
    case 'edit':
      return <EditToolView input={(input ?? {}) as never} output={output} status={status} />
    case 'bash':
      return <BashToolView input={(input ?? {}) as never} output={output} status={status} />
    case 'grep':
      return (
        <PatternToolView
          input={(input ?? {}) as never}
          output={output}
          status={status}
          noun="匹配"
        />
      )
    case 'glob':
      return (
        <PatternToolView
          input={(input ?? {}) as never}
          output={output}
          status={status}
          noun="文件"
        />
      )
    case 'task':
      return <TaskToolView input={input} output={output} status={status} />
    case 'todo':
      return <TodoToolView input={input} output={output} status={status} />
    case 'kanban':
      return <KanbanToolView input={input} output={output} status={status} />
    default:
      return <FallbackToolView tool={tool} input={input} output={output} status={status} />
  }
}

function renderHeaderSummary(tool: string, input: unknown): ReactNode {
  const i = (input ?? {}) as Record<string, unknown>
  if (
    (tool === 'read' || tool === 'write' || tool === 'edit') &&
    typeof i.path === 'string' &&
    i.path
  ) {
    return (
      <>
        {' · '}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: span 仅用于 stopPropagation 隔离冒泡，非交互元素 */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: 纯事件隔离，无交互语义，无需键盘事件 */}
        <span onClick={(e) => e.stopPropagation()}>
          <FilePathLink path={i.path} />
        </span>
      </>
    )
  }
  const label = toolSummary(tool, input)
  return label ? ` · ${label}` : null
}
