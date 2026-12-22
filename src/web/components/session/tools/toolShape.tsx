import { css } from '@linaria/core'
import { isTodoStatus } from '@shared/types/todo.js'
import type { TodoPhaseLike, ToolResult } from '@shared/types/tool.js'
import { isRecord, str } from '@/components/session/utils/shapes.js'

export type ToolViewProps<I = unknown> = {
  input: I
  output?: ToolResult
  status: string
}

const notice = css`
  margin-top: 4px;
  font-size: 12px;
  color: var(--haze-color-warning);
`

export function ShapeNotice({ dropped }: { dropped: number }) {
  return (
    <div className={notice} data-testid="tool-shape-notice">
      {dropped > 0
        ? `有 ${dropped} 项内容格式异常，已跳过（原始结果未随本视图展示）`
        : '结果格式异常，无法解析（原始结果未随本视图展示）'}
    </div>
  )
}

export { isRecord, str } from '@/components/session/utils/shapes.js'

export function strArg(input: unknown, key: string): { value?: string; broken: boolean } {
  if (!isRecord(input)) return { broken: input !== undefined && input !== null }
  const v = input[key]
  if (v === undefined || v === null) return { broken: false }
  const value = str(v)
  return value === undefined ? { broken: true } : { value, broken: false }
}

export type Sanitized<T> = { value: T; dropped: number; malformed: boolean }

export const UNREADABLE_RESULT_TEXT = '工具结果格式无法识别（可能是历史数据损坏），无法显示详情。'

export function sanitizeToolResult(raw: unknown): ToolResult {
  const unreadable = (): ToolResult => ({ _tag: 'error', error: UNREADABLE_RESULT_TEXT })
  if (!isRecord(raw)) return unreadable()
  const metadata = isRecord(raw.metadata) ? raw.metadata : undefined
  switch (raw._tag) {
    case 'success': {
      const output = str(raw.output)
      if (output === undefined) return unreadable()
      return metadata ? { _tag: 'success', output, metadata } : { _tag: 'success', output }
    }
    case 'truncated': {
      const output = str(raw.output)
      if (output === undefined) return unreadable()
      const totalLines =
        typeof raw.totalLines === 'number' && Number.isFinite(raw.totalLines) ? raw.totalLines : 0
      return {
        _tag: 'truncated',
        output,
        truncated: raw.truncated === true,
        totalLines,
        ...(metadata ? { metadata } : {}),
      }
    }
    case 'error': {
      const error = str(raw.error)
      if (error === undefined) return unreadable()
      return metadata ? { _tag: 'error', error, metadata } : { _tag: 'error', error }
    }
    case 'permission_required': {
      const reason = str(raw.reason)
      return reason === undefined ? unreadable() : { _tag: 'permission_required', reason }
    }
    default:
      return unreadable()
  }
}

export function resultText(output: ToolResult | undefined, fallback = ''): string {
  if (output?._tag !== 'success' && output?._tag !== 'truncated') return fallback
  return output.output
}

export type { TodoPhaseLike }

export type BoardLike = {
  columns: { id: string; name: string }[]
  cards: {
    id: string
    title: string
    columnId: string
    priority: 'high' | 'medium' | 'low'
    description: string | null
  }[]
}

export function wellFormedPhases(raw: unknown): Sanitized<TodoPhaseLike[]> {
  if (!Array.isArray(raw)) return { value: [], dropped: 0, malformed: true }
  let dropped = 0
  const phases: TodoPhaseLike[] = []
  for (const p of raw) {
    if (!isRecord(p) || typeof p.name !== 'string' || !Array.isArray(p.tasks)) {
      dropped++
      continue
    }
    const tasks: TodoPhaseLike['tasks'] = []
    for (const t of p.tasks) {
      if (!isRecord(t) || typeof t.content !== 'string') {
        dropped++
        continue
      }
      tasks.push({ content: t.content, status: isTodoStatus(t.status) ? t.status : 'pending' })
    }
    phases.push({ name: p.name, tasks })
  }
  return { value: phases, dropped, malformed: false }
}

export function wellFormedBoard(raw: unknown): Sanitized<BoardLike> {
  const empty: Sanitized<BoardLike> = {
    value: { columns: [], cards: [] },
    dropped: 0,
    malformed: false,
  }
  if (raw === undefined || raw === null) return empty
  if (!isRecord(raw)) return { value: empty.value, dropped: 0, malformed: true }
  let dropped = 0
  const columns: BoardLike['columns'] = []
  if (Array.isArray(raw.columns)) {
    for (const c of raw.columns) {
      if (!isRecord(c) || typeof c.id !== 'string' || typeof c.name !== 'string') {
        dropped++
        continue
      }
      columns.push({ id: c.id, name: c.name })
    }
  } else if (raw.columns !== undefined) {
    dropped++
  }
  const cards: BoardLike['cards'] = []
  if (Array.isArray(raw.cards)) {
    for (const c of raw.cards) {
      if (
        !isRecord(c) ||
        typeof c.id !== 'string' ||
        typeof c.title !== 'string' ||
        typeof c.columnId !== 'string'
      ) {
        dropped++
        continue
      }
      cards.push({
        id: c.id,
        title: c.title,
        columnId: c.columnId,
        priority: c.priority === 'high' || c.priority === 'medium' ? c.priority : 'low',
        description: str(c.description) ?? null,
      })
    }
  } else if (raw.cards !== undefined) {
    dropped++
  }
  return { value: { columns, cards }, dropped, malformed: false }
}
