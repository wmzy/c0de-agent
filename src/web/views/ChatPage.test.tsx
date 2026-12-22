import { createRoutes, MemoryRouter, View } from '@native-router/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { projectAPI } from '@/services/project.js'
import { ChatPage } from '@/views/ChatPage.js'

vi.mock('@/components/TopBar.js', () => ({ TopBar: () => null }))
vi.mock('@/components/TerminalPanel.js', () => ({
  TerminalPanel: ({ cwd, cwdLoadError }: { cwd?: string; cwdLoadError?: unknown }) => (
    <div>
      <span data-testid="terminal-cwd">{cwd ?? '(无)'}</span>
      {cwdLoadError ? (
        <button
          type="button"
          data-testid="terminal-cwd-retry"
          onClick={() => {
            ;(cwdLoadError as { retry: () => void }).retry()
          }}
        >
          retry
        </button>
      ) : null}
    </div>
  ),
}))
vi.mock('@/views/ChatView.js', () => ({ ChatView: () => null }))
vi.mock('@/views/SessionList.js', () => ({ SessionList: () => null }))
vi.mock('@/views/FilePreview.js', () => ({
  FilePreview: ({ path }: { path: string }) => <div data-testid="preview">{path}</div>,
}))
vi.mock('@/hooks/useTerminal.js', () => ({
  useTerminal: () => ({ open: false, toggleOpen: vi.fn() }),
}))
function makeProject(id = 'p1') {
  return {
    id,
    name: `项目 ${id}`,
    worktree: '/tmp/demo',
    vcs: 'git' as const,
    gitRemote: null,
    gitBranch: 'main',
    createdAt: 1,
    updatedAt: 1,
  }
}

vi.mock('@/services/project.js', () => ({
  projectAPI: {
    get: vi.fn(async (id: string) => ({
      id,
      name: `项目 ${id}`,
      worktree: '/tmp/demo',
      vcs: 'git' as const,
      gitRemote: null,
      gitBranch: 'main',
      createdAt: 1,
      updatedAt: 1,
    })),
  },
  projectKey: (id: string) => ['project', id],
}))

vi.mock('@/views/FileBrowser.js', async () => {
  const { useRouter } = await import('@native-router/react')
  const { navigateTo } = await import('@/navigateTo.js')
  return {
    FileBrowser: ({ onPick }: { onPick: (path: string) => void }) => {
      const router = useRouter()
      return (
        <div>
          <button type="button" data-testid="pick-file" onClick={() => onPick('src/app.ts')}>
            pick
          </button>
          <button
            type="button"
            data-testid="switch-project"
            onClick={() =>
              navigateTo(router, '/projects/:projectId', { params: { projectId: 'p2' } })
            }
          >
            switch project
          </button>
          <button
            type="button"
            data-testid="switch-session"
            onClick={() =>
              navigateTo(router, '/projects/:projectId/sessions/:sessionId', {
                params: { projectId: 'p1', sessionId: 's2' },
              })
            }
          >
            switch session
          </button>
        </div>
      )
    },
  }
})

const testRoutes = createRoutes({
  children: [
    { path: '/projects/:projectId', component: () => ChatPage },
    { path: '/projects/:projectId/sessions/:sessionId', component: () => ChatPage },
  ],
})

async function renderAt(entry: string) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter routes={testRoutes} initialEntries={[entry]}>
        <View />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await act(async () => {})
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('ChatPage 切项目', () => {
  it('收起预览面板，不再显示上一个项目的文件', async () => {
    await renderAt('/projects/p1')

    fireEvent.click(screen.getByTestId('tab-files'))
    fireEvent.click(screen.getByTestId('pick-file'))
    await waitFor(() => expect(screen.getByTestId('preview').textContent).toBe('src/app.ts'))

    fireEvent.click(screen.getByTestId('switch-project'))

    await waitFor(() => expect(screen.queryByTestId('preview')).toBeNull())
  })

  it('同项目内换会话不收起预览（面板是项目作用域，不是会话作用域）', async () => {
    await renderAt('/projects/p1/sessions/s1')

    fireEvent.click(screen.getByTestId('tab-files'))
    fireEvent.click(screen.getByTestId('pick-file'))
    await waitFor(() => expect(screen.getByTestId('preview').textContent).toBe('src/app.ts'))

    await act(async () => {
      fireEvent.click(screen.getByTestId('switch-session'))
    })

    expect(screen.getByTestId('preview').textContent).toBe('src/app.ts')
  })
})

describe('ChatPage 项目信息读取失败', () => {
  it('把失败原因与重试交给终端面板，而不是让它默默退回无 cwd', async () => {
    vi.mocked(projectAPI.get).mockRejectedValue(new Error('项目服务暂时不可用'))
    await renderAt('/projects/p1/sessions/s1')

    await waitFor(() => expect(screen.getByTestId('terminal-cwd-retry')).toBeInTheDocument())
    expect(screen.getByTestId('terminal-cwd').textContent).toBe('(无)')

    vi.mocked(projectAPI.get).mockResolvedValue({
      ...makeProject(),
      worktree: '/tmp/demo',
    })
    fireEvent.click(screen.getByTestId('terminal-cwd-retry'))
    await waitFor(() => expect(screen.getByTestId('terminal-cwd').textContent).toBe('/tmp/demo'))
    expect(screen.queryByTestId('terminal-cwd-retry')).toBeNull()
  })
})
