import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BashToolView } from '@/components/session/tools/BashToolView.js'
import { FallbackToolView } from '@/components/session/tools/FallbackToolView.js'
import { KanbanToolView } from '@/components/session/tools/KanbanToolView.js'
import { PatternToolView } from '@/components/session/tools/PatternToolView.js'
import { TaskToolView } from '@/components/session/tools/TaskToolView.js'
import { TodoToolView } from '@/components/session/tools/TodoToolView.js'

afterEach(cleanup)

describe('TodoToolView 失败结果', () => {
  it('透出失败原因，而不是显示待办为空', () => {
    render(
      <TodoToolView
        input={{ op: 'view' }}
        status="error"
        output={{ _tag: 'error', error: 'todo store unavailable' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent('todo store unavailable')
    expect(screen.queryByText(/Todo list is empty/i)).toBeNull()
  })

  it('成功但无任务时才显示空态', () => {
    render(
      <TodoToolView
        input={{ op: 'view' }}
        status="completed"
        output={{ _tag: 'success', output: '', metadata: { phases: [] } }}
      />,
    )
    expect(screen.queryByTestId('tool-error')).toBeNull()
    expect(screen.getByText(/Todo list is empty/i)).toBeInTheDocument()
  })

  it('成功结果里内嵌的 Errors 行必须透出，而不是显示成一次成功的 done', () => {
    render(
      <TodoToolView
        input={{ op: 'done', task: '不存在的任务' }}
        status="completed"
        output={{
          _tag: 'success',
          output: 'Errors: Task "不存在的任务" not found.\nRemaining: 1.',
          metadata: {
            phases: [{ name: '阶段一', tasks: [{ content: '写文档', status: 'pending' }] }],
          },
        }}
      />,
    )
    expect(screen.getByTestId('tool-inline-error')).toHaveTextContent('not found')
    expect(screen.getByText('写文档')).toBeInTheDocument()
  })

  it('执行中（结果未到达）时不谎报待办为空', () => {
    render(<TodoToolView input={{ op: 'view' }} status="running" output={undefined} />)
    expect(screen.queryByText(/Todo list is empty/i)).toBeNull()
    expect(screen.getByTestId('todo-running')).toHaveTextContent('执行中')
  })
})

describe('Todo/Kanban 截断结果', () => {
  it('todo 截断时说明截断并渲染文本，而不是显示待办为空', () => {
    render(
      <TodoToolView
        input={{ op: 'view' }}
        status="completed"
        output={{
          _tag: 'truncated',
          output: 'Remaining items (1):\n  - 1-1: 写文档 [pending] (阶段一)',
          truncated: true,
          totalLines: 4210,
        }}
      />,
    )
    expect(screen.queryByText(/Todo list is empty/i)).toBeNull()
    expect(screen.getByTestId('tool-truncated')).toHaveTextContent('4210')
    expect(screen.getByTestId('tool-truncated-text')).toHaveTextContent('写文档')
  })

  it('kanban 截断时说明截断并渲染文本，而不是只剩 op 名', () => {
    render(
      <KanbanToolView
        input={{ op: 'view' }}
        status="completed"
        output={{
          _tag: 'truncated',
          output: '## 待办 (2)\n  🔴 [card-1] 修 bug\n  ⚪ [card-2] 写文档',
          truncated: true,
          totalLines: 3890,
        }}
      />,
    )
    expect(screen.getByTestId('tool-truncated')).toHaveTextContent('3890')
    expect(screen.getByTestId('tool-truncated-text')).toHaveTextContent('修 bug')
  })
})

describe('KanbanToolView 失败结果', () => {
  it('move 失败时透出原因，且不渲染看板', () => {
    render(
      <KanbanToolView
        input={{ op: 'move', id: 'card-1', columnId: 'col-9' }}
        status="error"
        output={{ _tag: 'error', error: 'column col-9 does not exist' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent('column col-9 does not exist')
    expect(screen.queryByText((_, el) => el?.textContent === '待办 (1)')).toBeNull()
  })

  it('成功时仍渲染看板列头（与失败分支区分）', () => {
    render(
      <KanbanToolView
        input={{ op: 'view' }}
        status="completed"
        output={{
          _tag: 'success',
          output: '',
          metadata: {
            board: {
              columns: [{ id: 'todo', name: '待办' }],
              cards: [
                {
                  id: 'card-1',
                  title: '写文档',
                  columnId: 'todo',
                  priority: 'high',
                  description: null,
                },
              ],
            },
          },
        }}
      />,
    )
    expect(screen.queryByTestId('tool-error')).toBeNull()
    expect(screen.getByText((_, el) => el?.textContent === '待办 (1)')).toBeInTheDocument()
    expect(screen.getByText('写文档')).toBeInTheDocument()
  })

  it('add 失败时透出原因', () => {
    render(
      <KanbanToolView
        input={{ op: 'add', title: '新卡' }}
        status="error"
        output={{ _tag: 'error', error: 'board locked' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent('board locked')
  })

  it('成功结果里内嵌的 Errors 行必须透出，而不是显示成一次成功的 move', () => {
    render(
      <KanbanToolView
        input={{ op: 'move', id: 'card-1', columnId: 'col-9' }}
        status="completed"
        output={{
          _tag: 'success',
          output: 'Errors: column col-9 does not exist\n\n## 待办 (1)\nTotal: 1 card(s).',
          metadata: {
            board: {
              columns: [{ id: 'todo', name: '待办' }],
              cards: [
                {
                  id: 'card-1',
                  title: '写文档',
                  columnId: 'todo',
                  priority: 'high',
                  description: null,
                },
              ],
            },
          },
        }}
      />,
    )
    expect(screen.getByTestId('tool-inline-error')).toHaveTextContent('column col-9 does not exist')
  })

  it('引用已删除列的卡片必须渲染，而不是变成一块空白看板', () => {
    render(
      <KanbanToolView
        input={{ op: 'view' }}
        status="completed"
        output={{
          _tag: 'success',
          output: '## 未归属列 (1)\n  [ghost-1] "修 bug"\nTotal: 1 card(s).',
          metadata: {
            board: {
              columns: [{ id: 'todo', name: '待办' }],
              cards: [
                {
                  id: 'ghost-1',
                  title: '修 bug',
                  columnId: 'col-deleted',
                  priority: 'high',
                  description: null,
                },
              ],
            },
          },
        }}
      />,
    )
    expect(screen.getByText((_, el) => el?.textContent === '未归属列 (1)')).toBeInTheDocument()
    expect(screen.getByText('修 bug')).toBeInTheDocument()
    expect(screen.queryByText('看板为空')).toBeNull()
  })

  it('正常列与未归属列同时渲染', () => {
    render(
      <KanbanToolView
        input={{ op: 'view' }}
        status="completed"
        output={{
          _tag: 'success',
          output: '',
          metadata: {
            board: {
              columns: [{ id: 'todo', name: '待办' }],
              cards: [
                { id: 'c1', title: '写文档', columnId: 'todo', priority: 'low', description: null },
                {
                  id: 'ghost-1',
                  title: '修 bug',
                  columnId: 'col-gone',
                  priority: 'high',
                  description: null,
                },
              ],
            },
          },
        }}
      />,
    )
    expect(screen.getByText((_, el) => el?.textContent === '待办 (1)')).toBeInTheDocument()
    expect(screen.getByText('写文档')).toBeInTheDocument()
    expect(screen.getByText((_, el) => el?.textContent === '未归属列 (1)')).toBeInTheDocument()
    expect(screen.getByText('修 bug')).toBeInTheDocument()
  })

  it('没有内嵌 Errors 行的正常成功结果不渲染失败块', () => {
    render(
      <KanbanToolView
        input={{ op: 'view' }}
        status="completed"
        output={{
          _tag: 'success',
          output: '## 待办 (0)\nTotal: 0 card(s).',
          metadata: { board: { columns: [], cards: [] } },
        }}
      />,
    )
    expect(screen.queryByTestId('tool-inline-error')).toBeNull()
    expect(screen.queryByTestId('tool-error')).toBeNull()
  })

  it('执行中（结果未到达）时不只剩 op 名，说明看板随结果返回', () => {
    render(<KanbanToolView input={{ op: 'view' }} status="running" output={undefined} />)
    expect(screen.getByText('kanban/view')).toBeInTheDocument()
    expect(screen.getByTestId('kanban-running')).toHaveTextContent('执行中')
  })
})

describe('TaskToolView 批量子 agent 状态', () => {
  const batchInput = {
    subagent_type: 'reviewer',
    context: '审查三个文件',
    tasks: [
      { description: '审查 a.ts', assignment: '看 a' },
      { description: '审查 b.ts', assignment: '看 b' },
      { description: '审查 c.ts', assignment: '看 c' },
    ],
  }

  it('部分失败时逐节点显示真实状态', () => {
    render(
      <TaskToolView
        input={batchInput}
        status="error"
        output={{
          _tag: 'error',
          error: 'Sub-agent failed: [task] boom',
          metadata: {
            subtasks: [
              { index: 0, status: 'completed' },
              { index: 1, status: 'completed' },
              { index: 2, status: 'failed' },
            ],
          },
        }}
      />,
    )
    expect(screen.getAllByText(/· 已完成/)).toHaveLength(2)
    expect(screen.getAllByText(/· 失败/)).toHaveLength(1)
    expect(screen.getByTestId('workflow-graph').textContent).toContain('审查 c.ts✗ reviewer · 失败')
    expect(screen.getByTestId('workflow-graph').textContent).toContain(
      '审查 a.ts✓ reviewer · 已完成',
    )
  })

  it('缺 metadata（旧历史消息）时回落到父工具状态', () => {
    render(<TaskToolView input={batchInput} status="running" output={undefined} />)
    expect(screen.getAllByText(/· 执行中/)).toHaveLength(3)
  })
})

describe('失败结果无文案兜底', () => {
  it('error 为空串时仍给出占位说明，不渲染空白', () => {
    render(
      <TodoToolView
        input={{ op: 'view' }}
        status="error"
        output={{ _tag: 'error', error: '   ' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent(/没有返回错误信息/)
  })

  it('status=error 但 output 缺失时不再静默渲染为空', () => {
    render(<TodoToolView input={{ op: 'view' }} status="error" />)
    expect(screen.getByTestId('tool-error')).toHaveTextContent(/没有返回错误信息/)
    expect(screen.queryByText(/Todo list is empty/i)).toBeNull()
  })

  it('status=error 但 output 缺失时看板也给出说明而非空行', () => {
    render(<KanbanToolView input={{ op: 'move' }} status="error" />)
    expect(screen.getByTestId('tool-error')).toBeInTheDocument()
  })

  it('运行中（status=running）不误报失败', () => {
    render(<TodoToolView input={{ op: 'view' }} status="running" />)
    expect(screen.queryByTestId('tool-error')).toBeNull()
  })
})

describe('PatternToolView（grep/glob）/Fallback/Task 失败结果', () => {
  it('grep 失败透出原因，不再渲染成命中样式', () => {
    render(
      <PatternToolView
        noun="匹配"
        input={{ pattern: 'foo' }}
        status="error"
        output={{ _tag: 'error', error: 'ripgrep not found' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent('ripgrep not found')
    expect(screen.queryByTestId('tool-output')).toBeNull()
  })

  it('grep 成功仍渲染输出', () => {
    render(
      <PatternToolView
        noun="匹配"
        input={{ pattern: 'foo' }}
        status="completed"
        output={{ _tag: 'success', output: 'a.ts:1:foo' }}
      />,
    )
    expect(screen.queryByTestId('tool-error')).toBeNull()
    expect(screen.getByTestId('tool-output')).toHaveTextContent('a.ts:1:foo')
  })

  it('glob 失败透出原因，空白 error 也给占位说明', () => {
    render(
      <PatternToolView
        noun="文件"
        input={{ pattern: '*.ts' }}
        status="error"
        output={{ _tag: 'error', error: '   ' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent(/没有返回错误信息/)
    expect(screen.queryByTestId('tool-output')).toBeNull()
  })

  it('FallbackToolView 失败透出原因，参数区仍保留', () => {
    render(
      <FallbackToolView
        tool="custom"
        input={{ real: 1 }}
        status="error"
        output={{ _tag: 'error', error: 'unsupported tool' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent('unsupported tool')
    expect(screen.getByTestId('fallback-args')).toHaveTextContent('real')
    expect(screen.queryByTestId('fallback-output')).toBeNull()
  })

  it('TaskToolView 失败且 error 为空时不再只剩一张图', () => {
    render(
      <TaskToolView
        input={{ prompt: 'do something', description: '子任务' }}
        status="error"
        output={{ _tag: 'error', error: '' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent(/没有返回错误信息/)
    expect(screen.queryByTestId('task-output')).toBeNull()
  })
})

describe('BashToolView 失败结果', () => {
  it('失败透出原因，不再与成功 stdout 同形', () => {
    render(
      <BashToolView
        input={{ command: 'bad' }}
        status="error"
        output={{ _tag: 'error', error: 'Command failed with exit code: 127\nboom' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent('127')
    expect(screen.getByTestId('tool-error')).toHaveTextContent('boom')
    expect(screen.queryByTestId('bash-output')).toBeNull()
    expect(screen.getByTestId('bash-command')).toBeInTheDocument()
  })

  it('error 为空串时仍给出占位说明，而不是整块空白', () => {
    render(
      <BashToolView
        input={{ command: 'bad' }}
        status="error"
        output={{ _tag: 'error', error: '' }}
      />,
    )
    expect(screen.getByTestId('tool-error')).toHaveTextContent(/没有返回错误信息/)
    expect(screen.queryByTestId('bash-output')).toBeNull()
  })

  it('status=error 但 output 缺失时不再静默渲染为空', () => {
    render(<BashToolView input={{ command: 'bad' }} status="error" />)
    expect(screen.getByTestId('tool-error')).toHaveTextContent(/没有返回错误信息/)
    expect(screen.queryByTestId('bash-output')).toBeNull()
  })

  it('成功仍走 bash-output，不渲染失败块', () => {
    render(
      <BashToolView
        input={{ command: 'echo hi' }}
        status="completed"
        output={{ _tag: 'success', output: 'hi', metadata: { exitCode: 0 } }}
      />,
    )
    expect(screen.getByTestId('bash-output')).toHaveTextContent('hi')
    expect(screen.getByTestId('bash-exit')).toHaveTextContent('0')
    expect(screen.queryByTestId('tool-error')).toBeNull()
  })
})
