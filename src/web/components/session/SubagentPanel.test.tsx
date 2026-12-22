import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatDuration, SubagentPanel } from '@/components/session/SubagentPanel.js'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SubagentPanel', () => {
  it('renders nothing when there are no subagents', () => {
    const { container } = render(<SubagentPanel subagents={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it('shows status, description, model, current tool and live elapsed time', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    render(
      <SubagentPanel
        subagents={[
          {
            childId: 'c1',
            agentType: 'coder',
            description: '写测试',
            status: 'running',
            model: 'gpt-4o',
            startedAt: 8_500,
            currentTool: 'bash',
          },
        ]}
      />,
    )
    const panel = screen.getByTestId('subagent-panel')
    expect(panel.textContent).toContain('运行中')
    expect(panel.textContent).toContain('coder')
    expect(panel.textContent).toContain('写测试')
    expect(panel.textContent).toContain('gpt-4o')
    expect(panel.textContent).toContain('工具：bash')
    expect(panel.textContent).toContain('1.5s')
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(panel.textContent).toContain('2.5s')
  })

  it('shows fixed durations and failed status for finished subagents', () => {
    render(
      <SubagentPanel
        subagents={[
          {
            childId: 'c1',
            agentType: 'researcher',
            description: '查资料',
            status: 'completed',
            startedAt: 1_000,
            endedAt: 4_200,
          },
          {
            childId: 'c2',
            agentType: 'coder',
            description: '改代码',
            status: 'failed',
            startedAt: 1_000,
            endedAt: 2_000,
          },
        ]}
      />,
    )
    const rows = screen.getAllByTestId('subagent-row')
    expect(rows[0]?.textContent).toContain('已完成')
    expect(rows[0]?.textContent).toContain('3.2s')
    expect(rows[1]?.textContent).toContain('失败')
    expect(rows[1]?.textContent).toContain('1.0s')
  })

  it('formatDuration formats minutes', () => {
    expect(formatDuration(65_000)).toBe('1m5s')
    expect(formatDuration(-5)).toBe('0.0s')
  })
})
