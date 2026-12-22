import { cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToolBlock } from '@/components/session/ToolBlock.js'
import type { RenderBlock } from '@/components/session/utils/normalizeParts.js'
import { FileSelectionContext } from '@/contexts/FileSelectionContext.js'

afterEach(() => cleanup())

function SelectionWrapper({
  children,
  openFile = vi.fn(),
}: {
  children: React.ReactNode
  openFile?: ReturnType<typeof vi.fn>
}) {
  return (
    <FileSelectionContext.Provider
      value={{ selectedFile: null, openFile: openFile as never, closeFile: () => {} }}
    >
      {children}
    </FileSelectionContext.Provider>
  )
}
const render = (ui: React.ReactNode) => rtlRender(ui, { wrapper: SelectionWrapper })

function toolBlock(
  over: Partial<Extract<RenderBlock, { type: 'tool' }>> = {},
): Extract<RenderBlock, { type: 'tool' }> {
  return {
    type: 'tool',
    id: '1',
    tool: 'read',
    input: { path: 'a.ts' },
    status: 'completed',
    ...over,
  }
}

describe('ToolBlock', () => {
  it('渲染状态 icon', () => {
    render(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    expect(screen.getByTestId('tool-status').getAttribute('data-status')).toBe('completed')
  })

  it('completed 默认折叠，body 不渲染', () => {
    render(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('false')
    expect(screen.queryByTestId('tool-body')).toBeNull()
  })

  it('running 默认展开', () => {
    render(<ToolBlock block={toolBlock({ status: 'running' })} />)
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
  })

  it('点击 header 切换展开/收起', () => {
    render(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('false')
    fireEvent.click(screen.getByTestId('tool-header'))
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    expect(screen.getByTestId('tool-body')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('tool-header'))
    expect(screen.queryByTestId('tool-body')).toBeNull()
  })

  it('折叠头的 aria-expanded 跟随展开状态翻转', () => {
    render(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    const header = screen.getByTestId('tool-header')
    expect(header.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
  })

  it('running → completed 自动收起一次', () => {
    const { rerender } = render(<ToolBlock block={toolBlock({ status: 'running' })} />)
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    rerender(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('false')
  })

  it('用户展开后状态变化不覆盖手动展开', () => {
    const { rerender } = render(<ToolBlock block={toolBlock({ status: 'running' })} />)
    rerender(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    fireEvent.click(screen.getByTestId('tool-header'))
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    rerender(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
  })

  it('摘要文本按工具类型生成（read 显示路径）', () => {
    render(<ToolBlock block={toolBlock({ tool: 'read', input: { path: 'src/a.ts' } })} />)
    expect(screen.getByTestId('tool-header')).toHaveTextContent('read · src/a.ts')
  })

  it('摘要文本按工具类型生成（bash 显示命令首行）', () => {
    render(
      <ToolBlock
        block={toolBlock({ tool: 'bash', input: { command: 'pnpm test' }, status: 'running' })}
      />,
    )
    expect(screen.getByTestId('tool-header')).toHaveTextContent('bash · $ pnpm test')
  })

  it('read 工具分发到 ReadToolView（展开后）', () => {
    render(
      <ToolBlock
        block={toolBlock({
          tool: 'read',
          input: { path: 'a.ts' },
          output: { _tag: 'success', output: 'x' },
        })}
      />,
    )
    fireEvent.click(screen.getByTestId('tool-header'))
    expect(screen.getByTestId('tool-body')).toBeInTheDocument()
  })

  it('header 文件路径为可点击链接，且点击不触发展开', () => {
    const openFile = vi.fn()
    render(
      <SelectionWrapper openFile={openFile}>
        <ToolBlock block={toolBlock({ tool: 'read', input: { path: 'src/a.ts' } })} />
      </SelectionWrapper>,
    )
    const link = screen.getByTestId('filepath-link')
    expect(link.textContent).toBe('src/a.ts')
    fireEvent.click(link)
    expect(openFile).toHaveBeenCalledWith('src/a.ts')
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('false')
  })

  it('header 内嵌文件路径链接按 Enter/Space 不被折叠逻辑吞掉', () => {
    render(
      <SelectionWrapper>
        <ToolBlock block={toolBlock({ tool: 'read', input: { path: 'src/a.ts' } })} />
      </SelectionWrapper>,
    )
    const link = screen.getByTestId('filepath-link')
    const header = screen.getByTestId('tool-header')
    expect(header.getAttribute('data-expanded')).toBe('false')
    expect(fireEvent.keyDown(link, { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(link, { key: ' ' })).toBe(true)
    expect(header.getAttribute('data-expanded')).toBe('false')
  })

  it('未知工具用 FallbackToolView（展开后）', () => {
    render(<ToolBlock block={toolBlock({ tool: 'custom', input: { x: 1 } })} />)
    fireEvent.click(screen.getByTestId('tool-header'))
    expect(screen.getByTestId('fallback-args')).toBeInTheDocument()
  })

  it('paused 状态 header 存在且标记 paused', () => {
    render(<ToolBlock block={toolBlock({ status: 'paused' })} />)
    expect(screen.getByTestId('tool-status').getAttribute('data-status')).toBe('paused')
  })

  it('error 默认展开，直接显示失败原因', () => {
    render(
      <ToolBlock
        block={toolBlock({
          status: 'error',
          output: { _tag: 'error', error: '文件不存在: /tmp/nope.ts' },
        })}
      />,
    )
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    expect(screen.getByTestId('tool-error')).toHaveTextContent('文件不存在: /tmp/nope.ts')
  })

  it('running → error 不自动收起', () => {
    const { rerender } = render(<ToolBlock block={toolBlock({ status: 'running' })} />)
    rerender(
      <ToolBlock
        block={toolBlock({ status: 'error', output: { _tag: 'error', error: '权限不足' } })}
      />,
    )
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    expect(screen.getByTestId('tool-error')).toHaveTextContent('权限不足')
  })

  it('伪失败（completed + Errors: 行）默认展开，直接显示原因', () => {
    render(
      <ToolBlock
        block={toolBlock({
          tool: 'todo',
          input: { op: 'done', task: '不存在的任务' },
          status: 'completed',
          output: {
            _tag: 'success',
            output: 'Errors: Task "不存在的任务" not found. Remaining: 1.',
            metadata: {
              phases: [{ name: '阶段一', tasks: [{ content: '写文档', status: 'pending' }] }],
            },
          },
        })}
      />,
    )
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    expect(screen.getByTestId('tool-inline-error')).toHaveTextContent('not found')
    expect(screen.getByTestId('tool-status').textContent).not.toBe('✓')
  })

  it('running → 伪失败 completed 不自动收起', () => {
    const { rerender } = render(
      <ToolBlock block={toolBlock({ tool: 'todo', input: { op: 'view' }, status: 'running' })} />,
    )
    rerender(
      <ToolBlock
        block={toolBlock({
          tool: 'todo',
          input: { op: 'view' },
          status: 'completed',
          output: { _tag: 'success', output: 'Errors: 未找到任务 "x"' },
        })}
      />,
    )
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    expect(screen.getByTestId('tool-inline-error')).toHaveTextContent('未找到任务')
  })

  it('bash 成功但正文含 Error: 行仍按成功呈现，不谎报 ⚠', () => {
    render(
      <ToolBlock
        block={toolBlock({
          tool: 'bash',
          input: { command: 'pytest -q' },
          status: 'completed',
          output: {
            _tag: 'success',
            output: '12 passed in 3s\nError: connection refused (informational)\n',
            metadata: { exitCode: 0 },
          },
        })}
      />,
    )
    expect(screen.getByTestId('tool-status').textContent).toBe('✓')
    expect(screen.getByTestId('tool-status').getAttribute('data-severity')).toBeNull()
    expect(screen.queryByTestId('tool-inline-error')).toBeNull()
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('false')
  })

  it('paused 默认展开并说明在等权限确认', () => {
    render(<ToolBlock block={toolBlock({ status: 'paused' })} />)
    expect(screen.getByTestId('tool-header').getAttribute('data-expanded')).toBe('true')
    expect(screen.getByTestId('tool-body')).toHaveTextContent('等待权限确认')
  })
})

describe('ToolBlock 状态进无障碍树', () => {
  it('每种状态都有可读文案', () => {
    const { rerender } = render(<ToolBlock block={toolBlock({ status: 'running' })} />)
    expect(screen.getByRole('img', { name: '执行中' })).toBeInTheDocument()

    rerender(<ToolBlock block={toolBlock({ status: 'completed' })} />)
    expect(screen.getByRole('img', { name: '执行成功' })).toBeInTheDocument()

    rerender(
      <ToolBlock
        block={toolBlock({ status: 'error', output: { _tag: 'error', error: '权限不足' } })}
      />,
    )
    expect(screen.getByRole('img', { name: '执行失败' })).toBeInTheDocument()

    rerender(<ToolBlock block={toolBlock({ status: 'paused' })} />)
    expect(screen.getByRole('img', { name: '等待权限确认' })).toBeInTheDocument()
  })

  it('伪失败（completed + Errors: 行）读出「操作未生效」，不谎报执行成功', () => {
    render(
      <ToolBlock
        block={toolBlock({
          tool: 'todo',
          input: { op: 'done', task: '不存在的任务' },
          status: 'completed',
          output: { _tag: 'success', output: 'Errors: Task "不存在的任务" not found.' },
        })}
      />,
    )
    expect(screen.getByRole('img', { name: '操作未生效' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: '执行成功' })).toBeNull()
  })
})
