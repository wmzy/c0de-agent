import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryPanel } from '@/components/settings/MemoryPanel.js'
import { memoryAPI } from '@/services/memory.js'

vi.mock('@/services/memory.js', () => {
  const memoryAPI = {
    get: vi.fn(),
    consolidate: vi.fn(),
    clear: vi.fn(),
  }
  return {
    memoryAPI,
    memoryKey: (projectId: string) => ['memory', projectId],
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderPanel(projectId?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryPanel projectId={projectId} />
    </QueryClientProvider>,
  )
}

const baseState = {
  projectId: 'p1',
  cwd: '/repo',
  configured: true,
  canConsolidate: true,
  injectionTokenLimit: 15000,
  totalTokens: 120,
  queueDepth: 2,
  lastConsolidatedAt: 1770000000000,
  files: [
    { name: 'architecture.md', content: 'Use PGLite', tokens: 60 },
    { name: 'learned.md', content: 'Prefer small PRs', tokens: 60 },
  ],
}

describe('MemoryPanel', () => {
  it('展示各记忆文件、token、上次整合时间，并可立即整合与清空', async () => {
    vi.mocked(memoryAPI.get).mockResolvedValue(baseState)
    vi.mocked(memoryAPI.consolidate).mockResolvedValue({ result: { ran: true } })
    vi.mocked(memoryAPI.clear).mockResolvedValue({ ok: true })

    renderPanel('p1')

    await waitFor(() => expect(screen.getByTestId('memory-tokens')).toBeTruthy())
    expect(screen.getByTestId('memory-tokens').textContent).toContain('120 / 15000')
    expect(screen.getByTestId('memory-queue-depth').textContent).toContain('2')
    expect(screen.getByTestId('memory-file-architecture.md').textContent).toContain('Use PGLite')
    expect(screen.getByTestId('memory-file-learned.md').textContent).toContain('Prefer small PRs')

    fireEvent.click(screen.getByTestId('memory-consolidate'))
    await waitFor(() => expect(memoryAPI.consolidate).toHaveBeenCalledWith('p1'))

    fireEvent.click(screen.getByTestId('memory-clear'))
    fireEvent.click(await screen.findByText('清空'))
    await waitFor(() => expect(memoryAPI.clear).toHaveBeenCalledWith('p1'))
  })

  it('无项目时提示先打开项目，不请求记忆接口', () => {
    renderPanel(undefined)
    expect(screen.getByText(/打开一个项目后可查看/)).toBeTruthy()
    expect(memoryAPI.get).not.toHaveBeenCalled()
  })

  it('读取失败时展示错误原因', async () => {
    vi.mocked(memoryAPI.get).mockRejectedValue(new Error('记忆读取 500'))
    renderPanel('p1')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('记忆读取 500'))
  })
})
