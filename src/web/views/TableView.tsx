import { css } from '@linaria/core'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'
import type { TimelineRow } from '@/components/session/utils/timeline.js'
import { ellipsisCss } from '@/styles/shared.js'
import { formatCost, formatLatency, formatTimestamp, formatTokenCount } from '@/utils/format.js'

const wrap = css`
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
`

const filterBar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 16px;
  border-bottom: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
`

const filterInput = css`
  background: var(--haze-color-bg);
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  padding: 3px 8px;
  color: var(--haze-color-text);
  font-size: 12px;
  /* 自适应内容宽度：haze SelectCore 的 width:100% 会让每个筛选项撑满整行，
   * 4 个控件竖着排满一屏（实测每个 1106px），工具条形同失效。见 tokens.compactSelect。 */
  width: auto;
  max-width: 240px;
  /* 输入框/下拉的显示值单行截断（haze Input/Select 均为原生单行控件，
   * nowrap/overflow:hidden 是五件套里的无视觉差补全）。 */
  ${ellipsisCss}

  &:focus {
    outline: none;
    border-color: var(--haze-color-primary);
  }
`

const select = filterInput

const scroll = css`
  flex: 1;
  overflow: auto;
`

const table = css`
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;

  th,
  td {
    padding: 4px 8px;
    text-align: left;
    border-bottom: 1px solid var(--haze-color-border);
    white-space: nowrap;
  }

  th {
    position: sticky;
    top: 0;
    background: var(--haze-color-bg-subtle);
    color: var(--haze-color-text-secondary);
    font-weight: 500;
    z-index: 1;
  }

  tbody tr {
    cursor: pointer;

    &:hover {
      background: var(--haze-color-bg-subtle);
    }

    /* 焦点环用 :focus-visible（与 global.ts / KanbanView 同一口径）：键盘 Tab
     * 过去才显示，鼠标点击不显示。outline-offset:-1px 画在单元格分隔线内侧，
     * 不会被相邻 td 的背景盖住。 */
    &:focus-visible {
      outline: 2px solid var(--haze-color-primary);
      outline-offset: -1px;
    }
  }
`

const summaryCell = css`
  white-space: pre-wrap !important;
  word-break: break-word;
  max-width: 320px;
`

const dim = css`
  color: var(--haze-color-text-secondary);
`

const typeTag = css`
  display: inline-block;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  background: var(--haze-color-bg);
  border: 1px solid var(--haze-color-border);
`

const jsonRow = css`
  td {
    background: var(--haze-color-bg);
    white-space: normal !important;
  }

  pre {
    margin: 0;
    padding: 8px;
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 11px;
    max-height: 320px;
    overflow: auto;
  }
`

const tdCenter = css`
  text-align: center;
`

function typeLabel(row: TimelineRow): string {
  switch (row.kind) {
    case 'message':
      return '消息'
    case 'call':
      return '调用'
    case 'segment':
      return '段'
  }
}

function rowRole(row: TimelineRow): string {
  if (row.kind === 'message') return row.message.role
  return ''
}

function rowToolNames(row: TimelineRow): string[] {
  if (row.kind !== 'message') return []
  const names: string[] = []
  for (const p of row.message.content) {
    if (p._tag !== 'tool_call' && p._tag !== 'tool_result') continue
    if (!names.includes(p.tool)) names.push(p.tool)
  }
  return names
}

function rowToolName(row: TimelineRow): string {
  return rowToolNames(row)[0] ?? ''
}

function rowModel(row: TimelineRow): string {
  if (row.kind === 'call' || row.kind === 'segment') return row.segment.model
  return ''
}

function rowTime(row: TimelineRow): string {
  return formatTimestamp(row.ts)
}

function rowTokens(row: TimelineRow): string {
  if (row.kind !== 'call') return ''
  return `${formatTokenCount(row.call.usage.input)}→${formatTokenCount(row.call.usage.output)}`
}

function rowCost(row: TimelineRow): string {
  if (row.kind !== 'call') return ''
  if (row.call.cost == null) return `${formatCost(0)}（未估价）`
  return formatCost(row.call.cost)
}

function rowLatency(row: TimelineRow): string {
  if (row.kind !== 'call') return ''
  return formatLatency(row.call.latency.total)
}

function rowSummary(row: TimelineRow): string {
  switch (row.kind) {
    case 'message': {
      const m = row.message
      const textPart = m.content.find((p) => p._tag === 'text')
      if (textPart && textPart._tag === 'text') return textPart.text.slice(0, 120)
      const tool = rowToolName(row)
      if (tool) return `🔧 ${tool}`
      return '(空内容)'
    }
    case 'call': {
      const t = row.call.responseText.slice(0, 120)
      return t || '(无文本)'
    }
    case 'segment':
      return `${row.segment.trigger} · ${row.segment.tools.length} 工具`
  }
}

function rowJSON(row: TimelineRow): string {
  switch (row.kind) {
    case 'message':
      return JSON.stringify(row.message, null, 2)
    case 'call':
      return JSON.stringify(row.call, null, 2)
    case 'segment':
      return JSON.stringify(row.segment, null, 2)
  }
}

function rowFullText(row: TimelineRow): string {
  switch (row.kind) {
    case 'message': {
      const chunks: string[] = []
      for (const p of row.message.content) {
        if (p._tag === 'text' || p._tag === 'thinking' || p._tag === 'steering') chunks.push(p.text)
        else if (p._tag === 'tool_call') chunks.push(JSON.stringify(p.input ?? {}))
      }
      return chunks.join(' ')
    }
    case 'call':
      return row.call.responseText
    case 'segment':
      return `${row.segment.trigger} ${row.segment.model} ${row.segment.provider}`
  }
}

function rowSearchText(row: TimelineRow): string {
  const parts = [
    typeLabel(row),
    rowRole(row),
    ...rowToolNames(row),
    rowModel(row),
    rowSummary(row),
    rowFullText(row),
  ]
  return parts.join(' ').toLowerCase()
}

export function TableView({ rows, sessionId }: { rows: TimelineRow[]; sessionId?: string }) {
  const [q, setQ] = useState('')
  const [typeFilter, setTypeFilter] = useState<'all' | TimelineRow['kind']>('all')
  const [roleFilter, setRoleFilter] = useState('all')
  const [toolFilter, setToolFilter] = useState('all')
  const [openIdx, setOpenIdx] = useState<number | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId 只是复位的触发条件，不参与筛选计算
  useEffect(() => {
    setQ('')
    setTypeFilter('all')
    setRoleFilter('all')
    setToolFilter('all')
    setOpenIdx(null)
  }, [sessionId])

  const toolNames = useMemo(() => {
    const set = new Set<string>()
    for (const row of rows) {
      for (const t of rowToolNames(row)) set.add(t)
    }
    return [...set].sort()
  }, [rows])

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase()
    return rows.filter((row) => {
      if (typeFilter !== 'all' && row.kind !== typeFilter) return false
      if (roleFilter !== 'all' && rowRole(row) !== roleFilter) return false
      if (toolFilter !== 'all' && !rowToolNames(row).includes(toolFilter)) return false
      if (ql && !rowSearchText(row).includes(ql)) return false
      return true
    })
  }, [rows, q, typeFilter, roleFilter, toolFilter])

  return (
    <div className={wrap} data-testid="table-view">
      <div className={filterBar}>
        <SyncedInput
          className={filterInput}
          placeholder="搜索…"
          aria-label="搜索当前会话的消息与调用"
          value={q}
          onChange={(v) => setQ(v)}
          data-testid="table-search"
        />
        <SyncedSelect
          className={select}
          value={typeFilter}
          onValuesChange={(v) => setTypeFilter(v as 'all' | TimelineRow['kind'])}
          aria-label="类型筛选"
          data-testid="table-filter-type"
        >
          <option value="all">全部类型</option>
          <option value="message">消息</option>
          <option value="call">调用</option>
          <option value="segment">段</option>
        </SyncedSelect>
        <SyncedSelect
          className={select}
          value={roleFilter}
          onValuesChange={(v) => setRoleFilter(v as string)}
          aria-label="角色筛选"
          data-testid="table-filter-role"
        >
          <option value="all">全部角色</option>
          <option value="user">user</option>
          <option value="assistant">assistant</option>
          <option value="tool">tool</option>
        </SyncedSelect>
        <SyncedSelect
          className={select}
          value={toolFilter}
          onValuesChange={(v) => setToolFilter(v as string)}
          aria-label="工具筛选"
          data-testid="table-filter-tool"
        >
          <option value="all">全部工具</option>
          {toolNames.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </SyncedSelect>
        <span className={dim}>
          {filtered.length}/{rows.length}
        </span>
      </div>
      <div className={scroll}>
        <table className={table}>
          <thead>
            <tr>
              <th>#</th>
              <th>类型</th>
              <th>角色/工具</th>
              <th>时间</th>
              <th>tokens</th>
              <th>延迟</th>
              <th>cost</th>
              <th>摘要</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => {
              const idx = rows.indexOf(row)
              const open = openIdx === idx
              const tools = rowToolNames(row)
              const toggle = () => setOpenIdx(open ? null : idx)
              return (
                <Fragment key={`g-${idx}`}>
                  <tr
                    onClick={toggle}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggle()
                      }
                    }}
                    tabIndex={0}
                    aria-expanded={open}
                    data-testid="table-row"
                  >
                    <td className={dim}>{idx}</td>
                    <td>
                      <span className={typeTag}>{typeLabel(row)}</span>
                    </td>
                    <td>{tools.join(' ') || rowRole(row) || rowModel(row) || '—'}</td>
                    <td className={dim}>{rowTime(row)}</td>
                    <td>{rowTokens(row) || '—'}</td>
                    <td>{rowLatency(row) || '—'}</td>
                    <td>{rowCost(row) || '—'}</td>
                    <td className={summaryCell}>{rowSummary(row)}</td>
                  </tr>
                  {open && (
                    <tr className={jsonRow} data-testid="table-row-json">
                      <td colSpan={8}>
                        <pre>{rowJSON(row)}</pre>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className={tdCenter}>
                  <span className={dim}>无匹配项</span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
