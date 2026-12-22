import { css } from '@linaria/core'
import { isTodoStatus } from '@shared/types/todo.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from 'haze-ui'
import { useEffect, useState } from 'react'
import { SyncedInput } from '@/components/SyncedControls.js'
import { STATUS_COLORS, TASK_ICONS } from '@/components/session/tools/todoShared.js'
import { toolInlineErrorText } from '@/components/session/tools/toolError.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { kanbanAPI } from '@/services/kanban.js'
import {
  type TodoOp,
  type TodoOpResult,
  type TodoPhase,
  todoAPI,
  todoKey,
} from '@/services/todo.js'
import { TOUCH } from '@/styles/breakpoints.js'
import { disabledCss, ellipsisCss } from '@/styles/shared.js'
import { inputStyle } from '@/styles/tokens.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'
import { storageGet, storageSet } from '@/utils/storage.js'
import { LoadError } from '@/views/_shared/errorState.js'

const wrapper = css`
  border-top: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  flex-shrink: 0;
`

const summaryBar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 12px;
  font: inherit;
  font-size: 12px;
  text-align: left;
  color: var(--haze-color-text-secondary);
  background: none;
  border: none;
  cursor: pointer;
  user-select: none;

  &:hover {
    background: var(--haze-color-bg-subtle, color-mix(in srgb, var(--haze-color-bg) 95%, var(--haze-color-text) 5%));
  }
`

const summaryIcon = css`
  font-size: 13px;
  flex-shrink: 0;
`

const summaryProgress = css`
  font-weight: 600;
  color: var(--haze-color-text);
  flex-shrink: 0;
`

const summaryDivider = css`
  opacity: 0.3;
  flex-shrink: 0;
`

const summaryCurrent = css`
  ${ellipsisCss}
  flex: 1;
`

const summaryCurrentTask = css`
  color: var(--haze-color-text);
`

const expandIcon = css`
  flex-shrink: 0;
  font-size: 10px;
  color: var(--haze-color-text-secondary);
`

const body = css`
  max-height: 240px;
  overflow-y: auto;
  padding: 2px 0 6px;
`

const phaseGroup = css`
  margin-bottom: 2px;
`

const phaseHeader = css`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px 1px;
  font-size: 11px;
  font-weight: 700;
  color: var(--haze-color-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.05em;
`

const phaseProgress = css`
  font-weight: 400;
  opacity: 0.7;
  font-size: 10px;
`

const taskItem = css`
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 2px 12px;
  font-size: 13px;
  line-height: 1.4;

  &:hover {
    background: var(--haze-color-bg-subtle, color-mix(in srgb, var(--haze-color-bg) 95%, var(--haze-color-text) 5%));
  }
`

const taskToggle = css`
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 0;
  font: inherit;
  text-align: left;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
`

const taskIcon = css`
  flex-shrink: 0;
  width: 16px;
  text-align: center;
  font-size: 13px;
  line-height: 1.4;
  user-select: none;
`

const taskText = css`
  flex: 1;
  min-width: 0;
  word-break: break-word;
`

const taskDone = css`
  text-decoration: line-through;
  color: var(--haze-color-text-secondary);
`

const taskAbandoned = css`
  text-decoration: line-through;
  opacity: 0.5;
`

const taskActions = css`
  flex-shrink: 0;
  display: flex;
  gap: 2px;
  opacity: 0;
  /* 隐藏态不吞点击：opacity:0 的按钮照样接收 pointer 事件，
     触屏滑动阅读长任务时那一击会静默命中「放弃/删除」，任务被移除且无撤销。
     与 BranchTree 会话行删除按钮同一口径：显形时才允许命中。
     键盘不受影响——focus 与 pointer-events 无关，Tab 仍能进入。 */
  pointer-events: none;
  transition: opacity 0.15s;

  button {
    font-size: 11px;
    padding: 0 3px;
    border: none;
    background: transparent;
    color: var(--haze-color-text-secondary);
    cursor: pointer;

    &:hover {
      color: var(--haze-color-primary);
    }
  }
`

const taskItemHover = css`
  &:hover .${taskActions},
  &:focus-within .${taskActions} {
    opacity: 1;
    pointer-events: auto;
  }

  /* 触屏分支：TOUCH 必须写在顶层、括号内不能插 & —— 「TOUCH & .x {}」这种
     写法会被 postcss-nested 解析成 media 内先悬空一个 &，产出 @media not all，
     规则整条失效（实测编译结果如此）。与 BranchTree 同一写法。 */
  ${TOUCH} {
    & .${taskActions} {
      opacity: 1;
      pointer-events: auto;
    }
  }
`

const addForm = css`
  display: flex;
  gap: 4px;
  padding: 4px 12px 6px;
`

const input = css`
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
  font: inherit;
  font-size: 13px;
  outline: none;

  &:focus {
    border-color: var(--haze-color-primary);
  }
`

const addBtn = css`
  padding: 3px 10px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;

  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }

  ${disabledCss}
`

const primaryBtn = css`
  background: var(--haze-color-primary);
  color: var(--haze-color-bg);
  border-color: var(--haze-color-primary);

  &:hover {
    opacity: 0.9;
    color: var(--haze-color-bg);
  }
`

const errorText = css`
  color: var(--haze-color-danger);
  font-size: 12px;
  padding: 2px 12px;
`

function activeTaskInfo(phases: TodoPhase[]) {
  for (const phase of phases) {
    for (const task of phase.tasks) {
      if (task.status === 'in_progress') return { phase: phase.name, content: task.content }
    }
  }
  return null
}

export function TodoPanel({ sessionId, projectId }: { sessionId: string; projectId?: string }) {
  const queryClient = useQueryClient()
  const [collapsed, setCollapsed] = useState(() => storageGet('c0de-agent:todoCollapsed') === '1')
  const [showAdd, setShowAdd] = useState(false)
  const [newTask, setNewTask] = useState('')
  const [newPhase, setNewPhase] = useState('')
  const [error, setError] = useState('')
  const [exportResult, setExportResult] = useState<string | null>(null)
  const scopeGuard = useScopeGuard(sessionId)

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId 只是复位的触发条件，不参与计算
  useEffect(() => {
    setShowAdd(false)
    setNewTask('')
    setNewPhase('')
    setError('')
    setExportResult(null)
  }, [sessionId])

  const isCurrentScope = (gen: number) => !scopeGuard.stale(gen)

  const {
    data,
    isLoading,
    isError,
    error: queryError,
    refetch,
  } = useQuery({
    queryKey: todoKey(sessionId),
    queryFn: () => todoAPI.get(sessionId),
  })

  const loadFailed = isError

  const phases: TodoPhase[] = data?.phases ?? []

  const exportMutation = useMutation({
    mutationFn: async ({ pid, todos }: { pid: string; todos: string[] }) => {
      let count = 0
      for (const title of todos) {
        await kanbanAPI.addCard(pid, { title })
        count += 1
      }
      return count
    },
    onMutate: () => ({ gen: scopeGuard.token() }),
    onSuccess: (count, _vars, ctx) => {
      if (!ctx || !isCurrentScope(ctx.gen)) return
      const gen = ctx.gen
      setExportResult(`已导出 ${count} 个任务到看板`)
      setError('')
      setTimeout(() => {
        if (isCurrentScope(gen)) setExportResult(null)
      }, 4000)
    },
    onError: (e: Error, _vars, ctx) => {
      if (!ctx || !isCurrentScope(ctx.gen)) return
      setExportResult(null)
      setError(`导出到看板失败：${messageOf(e)}`)
    },
  })

  const handleExportToKanban = () => {
    if (!projectId) return
    if (loadFailed) {
      setError('待办读取失败，无法导出。请先重试读取。')
      return
    }
    const todos = phases
      .flatMap((p) => p.tasks)
      .filter((t) => t.status === 'pending' || t.status === 'in_progress')
      .map((t) => t.content)
    if (todos.length === 0) {
      setError('没有可导出的未完成任务')
      return
    }
    exportMutation.mutate({ pid: projectId, todos })
  }

  const execMutation = useMutation({
    mutationFn: ({ sessionId: sid, op }: { sessionId: string; op: TodoOp }) =>
      todoAPI.exec(sid, op),
    onMutate: () => ({ gen: scopeGuard.token() }),
    onSuccess: (result: TodoOpResult, vars: { sessionId: string; op: TodoOp }, ctx) => {
      const inlineError = toolInlineErrorText({ _tag: 'success', output: result.output }, 'todo')
      if (inlineError) {
        if (ctx && isCurrentScope(ctx.gen)) setError(`操作未生效：${inlineError}`)
        return
      }
      queryClient.setQueryData(todoKey(vars.sessionId), { phases: result.phases })
      if (!ctx || !isCurrentScope(ctx.gen)) return
      setError('')
      if (vars.op.op === 'append') {
        setNewTask('')
        setNewPhase('')
      }
    },
    onError: (e: Error, _vars, ctx) => {
      if (!ctx || !isCurrentScope(ctx.gen)) return
      setError(messageOf(e))
    },
  })

  const toggleTask = (taskContent: string, status: string) => {
    const op: TodoOp =
      status === 'completed' || status === 'abandoned'
        ? { op: 'start', task: taskContent }
        : { op: 'done', task: taskContent }
    execMutation.mutate({ sessionId, op })
  }

  const dropTask = (taskContent: string) => {
    execMutation.mutate({ sessionId, op: { op: 'drop', task: taskContent } })
  }

  const removeTask = (taskContent: string) => {
    execMutation.mutate({ sessionId, op: { op: 'rm', task: taskContent } })
  }

  const handleAdd = () => {
    if (!newTask.trim()) return
    const phaseName = newPhase.trim() || (phases[0]?.name ?? 'Tasks')
    execMutation.mutate({
      sessionId,
      op: { op: 'append', phase: phaseName, items: [newTask.trim()] },
    })
  }

  const toggleCollapse = () => {
    const next = !collapsed
    setCollapsed(next)
    storageSet('c0de-agent:todoCollapsed', next ? '1' : '0')
  }

  const totalTasks = phases.reduce((sum, p) => sum + p.tasks.length, 0)
  const doneTasks = phases.reduce(
    (sum, p) =>
      sum + p.tasks.filter((t) => t.status === 'completed' || t.status === 'abandoned').length,
    0,
  )
  const current = activeTaskInfo(phases)

  const statusText = isLoading
    ? '加载中…'
    : loadFailed
      ? '读取失败，点此重试'
      : totalTasks === 0
        ? '暂无任务，点击添加'
        : null

  const openAddForm = () => {
    setCollapsed(false)
    setShowAdd(true)
  }

  const addTaskForm = (
    <div className={addForm}>
      <SyncedInput
        className={`${inputStyle} ${input}`}
        placeholder="任务描述…"
        aria-label="任务描述"
        value={newTask}
        onChange={(v) => setNewTask(v)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return
          if (e.key === 'Enter') handleAdd()
          if (e.key === 'Escape') setShowAdd(false)
        }}
      />
      <SyncedInput
        className={`${inputStyle} ${input}`}
        placeholder="阶段（可选）"
        aria-label="阶段（可选）"
        style={{ flex: '0 0 100px' }}
        value={newPhase}
        onChange={(v) => setNewPhase(v)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return
          if (e.key === 'Enter') handleAdd()
          if (e.key === 'Escape') setShowAdd(false)
        }}
      />
      <button
        type="button"
        className={`${inputStyle} ${addBtn} ${primaryBtn}`}
        onClick={handleAdd}
        disabled={!newTask.trim() || execMutation.isPending}
      >
        添加
      </button>
    </div>
  )

  return (
    <div className={wrapper} data-testid="todo-panel">
      <button
        type="button"
        className={summaryBar}
        onClick={loadFailed ? () => void refetch() : totalTasks > 0 ? toggleCollapse : openAddForm}
        aria-expanded={!loadFailed && totalTasks > 0 ? !collapsed : undefined}
      >
        <span className={summaryIcon}>📋</span>
        <span className={summaryProgress}>任务</span>
        <span
          className={summaryCurrent}
          title="会话内 agent 待办（todo 工具维护），独立于「看板」页的项目级任务看板；可用「导出到看板」把未完成任务复制到项目看板"
          data-testid="todo-scope-hint"
        >
          本会话待办
        </span>
        {totalTasks > 0 && (
          <span className={phaseProgress}>
            {doneTasks}/{totalTasks}
          </span>
        )}
        {current && (
          <>
            <span className={summaryDivider}>·</span>
            <span className={summaryCurrent}>
              <span className={summaryCurrentTask}>{current.content}</span>
            </span>
          </>
        )}
        {statusText && !showAdd && (
          <span
            className={summaryCurrent}
            style={loadFailed ? { color: 'var(--haze-color-danger)' } : undefined}
          >
            {statusText}
          </span>
        )}
        <span className={expandIcon} aria-hidden="true">
          {loadFailed ? '↻' : collapsed ? '▾' : '▴'}
        </span>
      </button>

      {!collapsed && loadFailed && (
        <LoadError
          title="待办读取失败"
          detail={messageOfOr(queryError, '无法读取本会话的待办。')}
          onRetry={() => void refetch()}
          retryTestId="todo-retry"
          testId="todo-load-error"
        />
      )}

      {!collapsed && totalTasks > 0 && (
        <div className={body}>
          {phases.map((phase) => {
            const done = phase.tasks.filter(
              (t) => t.status === 'completed' || t.status === 'abandoned',
            ).length
            return (
              <div key={phase.name} className={phaseGroup}>
                <div className={phaseHeader}>
                  <span>{phase.name}</span>
                  <span className={phaseProgress}>
                    {done}/{phase.tasks.length}
                  </span>
                </div>
                {phase.tasks.map((task) => {
                  const status = isTodoStatus(task.status) ? task.status : 'pending'
                  return (
                    <div key={task.content} className={`${taskItem} ${taskItemHover}`}>
                      <button
                        type="button"
                        className={taskToggle}
                        onClick={() => toggleTask(task.content, task.status)}
                      >
                        <span className={taskIcon} style={{ color: STATUS_COLORS[status] }}>
                          {TASK_ICONS[status]}
                        </span>
                        <span
                          className={`${taskText} ${
                            status === 'completed'
                              ? taskDone
                              : status === 'abandoned'
                                ? taskAbandoned
                                : ''
                          }`}
                        >
                          {task.content}
                        </span>
                      </button>
                      <div className={taskActions}>
                        {status !== 'abandoned' && (
                          <Button
                            title="放弃"
                            aria-label={`放弃任务：${task.content}`}
                            variant="outline"
                            onClick={() => dropTask(task.content)}
                          >
                            ✕
                          </Button>
                        )}
                        <Button
                          title="删除"
                          aria-label={`删除任务：${task.content}`}
                          variant="outline"
                          onClick={() => removeTask(task.content)}
                        >
                          🗑
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })}
          {showAdd && addTaskForm}
        </div>
      )}

      {showAdd && (collapsed || totalTasks === 0) && addTaskForm}

      {error && (
        <div className={errorText} role="alert">
          {error}
        </div>
      )}
      {exportResult && (
        <div
          className={errorText}
          style={{ color: 'var(--haze-color-success)' }}
          data-testid="todo-export-result"
        >
          {exportResult}
        </div>
      )}
      <div
        style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '4px 12px 8px' }}
      >
        <button
          type="button"
          className={`${inputStyle} ${addBtn}`}
          onClick={openAddForm}
          title="手动添加一条待办任务"
          data-testid="todo-add-task"
        >
          ＋ 添加任务
        </button>
        <button
          type="button"
          className={`${inputStyle} ${addBtn}`}
          onClick={handleExportToKanban}
          disabled={!projectId || exportMutation.isPending}
          title={projectId ? '把未完成任务导出为项目看板卡片' : '无项目上下文，无法导出'}
          data-testid="todo-export-kanban"
        >
          导出到看板
        </button>
      </div>
    </div>
  )
}
