import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Mock } from 'vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UsagePanel } from '@/components/settings/UsagePanel.js'

vi.mock('@/services/usage.js', () => {
  const usageAPI = { summary: vi.fn() }
  return {
    usageAPI,
    usageSummaryQueryOptions: (projectId?: string) => ({
      queryKey: ['usage', 'summary', projectId ?? 'all'],
      queryFn: () => usageAPI.summary(projectId),
    }),
  }
})

type UsagePanelProps = Parameters<typeof UsagePanel>[0]

function renderPanel(props: UsagePanelProps): void {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  render(wrap(<UsagePanel {...props} />))
}

function panelProps(overrides: Partial<UsagePanelProps> = {}): UsagePanelProps {
  return {
    budget: 0,
    budgetAction: 'warn',
    globalBudget: 0,
    tokenBudget: 0,
    globalTokenBudget: 0,
    onBudgetChange: vi.fn(),
    onBudgetActionChange: vi.fn(),
    onGlobalBudgetChange: vi.fn(),
    onTokenBudgetChange: vi.fn(),
    onGlobalTokenBudgetChange: vi.fn(),
    projectId: 'proj-1',
    scope: 'project',
    ...overrides,
  }
}

function baseSummary(overrides: Partial<{ inputTokens: number; outputTokens: number }> = {}) {
  return {
    priceCatalogVersion: 'test',
    totals: {
      inputTokens: overrides.inputTokens ?? 0,
      outputTokens: overrides.outputTokens ?? 0,
      cacheRead: 0,
      cost: 0,
      unknownCostCalls: 0,
      calls: 0,
    },
    currentMonth: {
      key: '2026-09',
      inputTokens: overrides.inputTokens ?? 0,
      outputTokens: overrides.outputTokens ?? 0,
      cacheRead: 0,
      cost: 0,
      unknownCostCalls: 0,
      calls: 0,
    },
    byMonth: [],
    byModel: [],
  }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('UsagePanel — token 预算护栏', () => {
  it('warn 模式 token 超支 → 显示告警与生效提示（不再静默）', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue(
      baseSummary({ inputTokens: 1500, outputTokens: 0 }),
    )

    renderPanel(panelProps({ tokenBudget: 1000 }))

    expect(await screen.findByTestId('usage-token-budget-warning')).toBeTruthy()
    expect(screen.getByTestId('usage-token-budget-hint')).toBeTruthy()
  })

  it('token 未超支 → 不显示告警', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue(baseSummary({ inputTokens: 10, outputTokens: 0 }))

    renderPanel(panelProps({ tokenBudget: 1000 }))

    await screen.findByTestId('usage-panel')
    expect(screen.queryByTestId('usage-token-budget-warning')).toBeNull()
  })

  it('全局视图渲染全局 token 预算输入框', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue(baseSummary())

    renderPanel(panelProps({ projectId: undefined, scope: 'global' }))

    expect(await screen.findByTestId('usage-global-token-budget')).toBeTruthy()
  })

  it('金额预算已设但未设 token 预算 + 价格未知调用 → 提示设置 token 预算兜底', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    const summary = baseSummary()
    summary.totals.unknownCostCalls = 3
    ;(usageAPI.summary as Mock).mockResolvedValue(summary)

    renderPanel(panelProps({ budget: 10 }))

    const warn = await screen.findByTestId('usage-unknown-cost-warning')
    expect(warn.textContent).toContain('token 预算兜底')
  })

  it('已设 token 预算时，价格未知调用的告警不含兜底引导', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    const summary = baseSummary()
    summary.totals.unknownCostCalls = 3
    ;(usageAPI.summary as Mock).mockResolvedValue(summary)

    renderPanel(panelProps({ budget: 10, tokenBudget: 1000 }))

    const warn = await screen.findByTestId('usage-unknown-cost-warning')
    expect(warn.textContent).not.toContain('token 预算兜底')
  })

  it('成本金额按十进制舍入展示（1.005 → $1.01）', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    const summary = {
      ...baseSummary(),
      byModel: [
        {
          model: 'm1',
          inputTokens: 0,
          outputTokens: 0,
          cacheRead: 0,
          cost: 1.005,
          unknownCostCalls: 0,
          calls: 1,
        },
      ],
    }
    ;(usageAPI.summary as Mock).mockResolvedValue(summary)

    renderPanel(panelProps())

    expect(await screen.findByText('$1.01')).toBeTruthy()
  })
})

describe('UsagePanel — 预算字段锁定随写入作用域', () => {
  it('全局口径分区 + 项目作用域 → 全局预算字段存在但锁定，并说明正解路径', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue(baseSummary())

    renderPanel(panelProps({ projectId: undefined, scope: 'project' }))

    const field = (await screen.findByTestId('usage-global-budget')) as HTMLInputElement
    expect(field.disabled).toBe(true)
    expect((screen.getByTestId('usage-global-token-budget') as HTMLInputElement).disabled).toBe(
      true,
    )
    expect(screen.getByTestId('usage-scope-hint').textContent).toContain('全局')
  })

  it('全局口径分区 + 全局作用域 → 可编辑、无锁定提示', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue(baseSummary())

    renderPanel(panelProps({ projectId: undefined, scope: 'global' }))

    const field = (await screen.findByTestId('usage-global-budget')) as HTMLInputElement
    expect(field.disabled).toBe(false)
    expect(screen.queryByTestId('usage-scope-hint')).toBeNull()
  })

  it('项目口径分区 + 全局作用域 → 项目预算字段锁定（否则会把本项目预算写进全局配置）', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue(baseSummary())

    renderPanel(panelProps({ projectId: 'proj-1', scope: 'global' }))

    const field = (await screen.findByTestId('usage-project-budget')) as HTMLInputElement
    expect(field.disabled).toBe(true)
    expect((screen.getByTestId('usage-token-budget') as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByTestId('usage-global-budget')).toBeNull()
    expect(screen.getByTestId('usage-scope-hint').textContent).toContain('项目')
  })

  it('项目口径分区 + 项目作用域 → 可编辑（默认路径不受影响）', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue(baseSummary())

    renderPanel(panelProps({ projectId: 'proj-1', scope: 'project' }))

    const field = (await screen.findByTestId('usage-project-budget')) as HTMLInputElement
    expect(field.disabled).toBe(false)
    expect(screen.queryByTestId('usage-scope-hint')).toBeNull()
  })
})

describe('UsagePanel — 读不到不等于 $0', () => {
  it('查询失败 → 报出后端原因 + 重试，且不渲染任何统计数字', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockRejectedValue(new Error('usage summary 500'))

    renderPanel(panelProps())

    const box = await screen.findByTestId('usage-load-error')
    expect(box.textContent).toContain('usage summary 500')
    expect(screen.getByTestId('usage-retry')).toBeTruthy()
    expect(screen.queryByText('月度')).toBeNull()
    expect(screen.queryByText('模型')).toBeNull()
    expect(screen.queryByTestId('usage-budget-warning')).toBeNull()
  })

  it('重试按钮重新发起查询', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockRejectedValue(new Error('boom'))
    renderPanel(panelProps())
    await screen.findByTestId('usage-load-error')

    ;(usageAPI.summary as Mock).mockResolvedValue(baseSummary())
    const { fireEvent } = await import('@testing-library/react')
    fireEvent.click(screen.getByTestId('usage-retry'))

    expect((usageAPI.summary as Mock).mock.calls.length).toBeGreaterThan(1)
    await screen.findByText('月度')
  })

  it('加载中不谎报空账本', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockReturnValue(new Promise(() => {}))

    renderPanel(panelProps())

    expect(await screen.findByTestId('usage-loading')).toBeTruthy()
    expect(screen.queryByText('月度')).toBeNull()
  })
})
