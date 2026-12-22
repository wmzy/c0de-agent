import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Mock } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchivePanel } from '@/components/ArchivePanel.js'

vi.mock('@/services/session.js', () => ({
  sessionAPI: {
    archives: vi.fn(),
  },
  sessionArchivesKey: (sessionId: string, q: string) => ['session', sessionId, 'archives', q],
  sessionsRootKey: () => ['sessions'],
  deletedSessionsKey: (projectId?: string) =>
    projectId ? ['sessions', 'deleted', projectId] : ['sessions', 'deleted'],
  deletedOrphansKey: () => ['sessions', 'deleted', 'orphans'],
  deletedOrphansCountKey: () => ['sessions', 'deleted', 'orphans-count'],
  sessionSearchKey: (projectId: string, q: string, includeDeleted: boolean) => [
    'sessions',
    'search',
    projectId,
    q,
    includeDeleted,
  ],
}))

const { sessionAPI } = await import('@/services/session.js')
const archives = sessionAPI.archives as Mock

beforeEach(() => {
  archives.mockReset()
})

afterEach(() => {
  cleanup()
})

function renderPanel() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <ArchivePanel sessionId="s1" onClose={() => {}} />
    </QueryClientProvider>,
  )
}

describe('ArchivePanel 读取失败', () => {
  it('500 时给出失败原因与重试入口，不显示「暂无归档」', async () => {
    archives.mockRejectedValue(new Error('归档查询失败：数据库忙'))
    renderPanel()

    const err = await screen.findByTestId('archive-load-error')
    expect(err.getAttribute('role')).toBe('alert')
    expect(err.textContent).toContain('归档加载失败')
    expect(err.textContent).toContain('数据库忙')
    expect(screen.getByTestId('archive-retry')).toBeTruthy()
    expect(screen.queryByText(/暂无归档/)).toBeNull()
  })

  it('重试后成功则改显列表', async () => {
    archives.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({
      archives: [
        {
          id: 'a1',
          archiveType: 'compaction',
          summary: '压缩掉 12 条旧消息',
          tokenCount: 1234,
          createdAt: 1719380000000,
          originalEntries: [{ role: 'user', content: [{ _tag: 'text', text: 'hi' }] }],
        },
      ],
    })
    renderPanel()

    await screen.findByTestId('archive-load-error')
    fireEvent.click(screen.getByTestId('archive-retry'))

    await waitFor(() => {
      expect(screen.getByText('压缩掉 12 条旧消息')).toBeTruthy()
    })
    expect(screen.queryByTestId('archive-load-error')).toBeNull()
  })

  it('真的没有归档时才是空态（且不出现失败提示）', async () => {
    archives.mockResolvedValue({ archives: [] })
    renderPanel()

    await waitFor(() => {
      expect(screen.getByText(/暂无归档/)).toBeTruthy()
    })
    expect(screen.queryByTestId('archive-load-error')).toBeNull()
  })

  it('搜索无命中时说「没有匹配」而不是「暂无归档」', async () => {
    archives.mockResolvedValue({ archives: [] })
    renderPanel()

    await screen.findByText(/暂无归档/)
    fireEvent.change(screen.getByTestId('archive-search'), { target: { value: 'zzzz' } })

    const empty = await screen.findByTestId('archive-no-match')
    expect(empty.textContent).toContain('没有匹配「zzzz」的归档')
    expect(screen.queryByText(/暂无归档/)).toBeNull()
  })
})
