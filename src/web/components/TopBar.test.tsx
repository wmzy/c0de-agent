import { createRoutes, MemoryRouter, View } from '@native-router/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Mock } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from '@/components/TopBar.js'
import { makeQueryClient } from '@/test-utils.js'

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

vi.mock('@/services/file.js', () => ({
  fileAPI: {
    gitStatus: vi.fn().mockResolvedValue({}),
    gitCommit: vi.fn(),
    gitLastCommit: vi.fn().mockResolvedValue({ commit: null }),
    gitBranches: vi.fn().mockResolvedValue({ branches: [] }),
    gitCheckout: vi.fn().mockResolvedValue({ branch: 'main' }),
    gitBranchCreate: vi.fn().mockResolvedValue({ branch: 'new-branch' }),
  },
}))

vi.mock('@/services/project.js', () => {
  const projectAPI = {
    remove: vi.fn(),
    current: vi.fn(),
  }
  return {
    projectAPI,
    currentProjectKey: () => ['project', 'current'],
    projectsKey: () => ['projects'],
    currentProjectQueryOptions: () => ({
      queryKey: ['project', 'current'],
      queryFn: () => projectAPI.current(),
    }),
  }
})

vi.mock('./AddProjectDialog.js', () => ({
  AddProjectDialog: ({
    onClose,
    onCreated,
  }: {
    onClose: () => void
    onCreated?: (p: { id: string; name: string }) => void
  }) => (
    <div data-testid="add-project-dialog">
      <button type="button" onClick={onClose} data-testid="add-project-close">
        close
      </button>
      <button
        type="button"
        onClick={() => onCreated?.({ id: 'new-id', name: 'new-project' })}
        data-testid="add-project-create"
      >
        create
      </button>
    </div>
  ),
}))

const state = vi.hoisted(() => ({
  projects: [{ id: 'p1', name: 'proj', gitBranch: 'main' as string | null }] as
    | Array<{ id: string; name: string; gitBranch: string | null }>
    | undefined,
  isLoading: false,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
}))

vi.mock('../hooks/useSession.js', () => ({
  useProjects: () => ({
    data: state.projects,
    isLoading: state.isLoading,
    isError: state.isError,
    error: state.error,
    refetch: state.refetch,
  }),
}))

afterEach(() => {
  cleanup()
})

async function renderWithProvider(node: React.ReactNode) {
  const qc = makeQueryClient()
  const view = render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
  await act(async () => {})
  return view
}

const testRoutes = createRoutes({
  children: [
    { path: '/', component: () => TestView },
    { path: '/settings', component: () => TestView },
    { path: '/projects/:projectId', component: () => TestView },
    { path: '/projects/:projectId/sessions/:sessionId', component: () => TestView },
    { path: '/projects/:projectId/kanban', component: () => TestView },
    { path: '/projects/:projectId/settings', component: () => TestView },
  ],
})

function TestView() {
  return <TopBar />
}

async function renderAt(path: string) {
  return await renderWithProvider(
    <MemoryRouter routes={testRoutes} initialEntries={[path]}>
      <View />
    </MemoryRouter>,
  )
}

async function renderAtProject(projectId: string) {
  return renderAt(`/projects/${projectId}`)
}

async function renderNotFound(path: string) {
  return await renderWithProvider(
    <MemoryRouter routes={testRoutes} initialEntries={[path]} notFound={<TopBar />}>
      <View />
    </MemoryRouter>,
  )
}

function currentNavLabel(): string | null {
  const el = document.querySelector('header nav a[aria-current="page"]')
  return el ? el.textContent.trim() : null
}

describe('TopBar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.projects = [{ id: 'p1', name: 'proj', gitBranch: 'main' }]
    state.isLoading = false
    state.isError = false
    state.error = null
  })

  it('渲染品牌与导航入口', async () => {
    await renderAt('/')
    expect(screen.getByText('c0de-agent')).toBeTruthy()
    expect(screen.getByText('会话')).toBeTruthy()
    expect(screen.getByText('设置')).toBeTruthy()
  })

  it('设置页可导航（设置链接存在且带 href）', async () => {
    await renderAt('/')
    const settingsLink = screen.getByText('设置').closest('a')
    expect(settingsLink).toBeTruthy()
    expect(settingsLink?.getAttribute('href')).toBe('/settings')
  })

  it('在设置路由时高亮设置入口', async () => {
    await renderAt('/settings')
    const settingsLink = screen.getByText('设置').closest('a')
    expect(settingsLink?.getAttribute('data-active')).not.toBeUndefined()
  })

  it('无项目上下文时会话入口指向根路径', async () => {
    await renderAt('/settings')
    const sessionsLink = screen.getByText('会话').closest('a')
    expect(sessionsLink?.getAttribute('href')).toBe('/')
  })

  it('项目上下文时会话入口指向当前项目路由', async () => {
    await renderAtProject('abc123')
    const sessionsLink = screen.getByText('会话').closest('a')
    expect(sessionsLink?.getAttribute('href')).toBe('/projects/abc123')
  })

  it('无项目上下文时看板入口解析当前项目，而不是退回会话首页', async () => {
    const { projectAPI } = await import('@/services/project.js')
    ;(projectAPI.current as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'abc123',
      name: 'proj',
    })

    await renderAt('/settings')

    await waitFor(() => {
      expect(screen.getByTestId('nav-kanban').getAttribute('href')).toBe('/projects/abc123/kanban')
    })
  })

  it('当前项目解析不出来时看板入口退回根路径（与修复前一致）', async () => {
    const { projectAPI } = await import('@/services/project.js')
    ;(projectAPI.current as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('请在项目目录启动 c0de serve'),
    )

    await renderAt('/settings')

    await waitFor(() => {
      expect(projectAPI.current).toHaveBeenCalled()
    })
    expect(screen.getByTestId('nav-kanban').getAttribute('href')).toBe('/')
  })

  it('当前导航项以 aria-current=page 暴露，且同一时刻只有一项', async () => {
    await renderAt('/settings')
    expect(currentNavLabel()).toBe('设置')

    cleanup()

    await renderAtProject('abc123')
    expect(currentNavLabel()).toBe('会话')

    cleanup()

    await renderAt('/projects/abc123/kanban')
    expect(currentNavLabel()).toBe('项目看板')

    expect(document.querySelectorAll('header nav a[aria-current="page"]').length).toBe(1)
  })

  it('未命中路由时没有任何导航项被标成当前页', async () => {
    await renderNotFound('/no-such-page')

    expect(screen.getByTestId('nav-kanban')).toBeTruthy()
    expect(currentNavLabel()).toBeNull()
    expect(screen.getByText('会话').closest('a')?.getAttribute('data-active')).toBeNull()
  })

  it('项目上下文时显示项目名与分支', async () => {
    state.projects = [{ id: 'p1', name: 'my-app', gitBranch: 'develop' }]
    await renderAtProject('p1')

    await waitFor(() => {
      expect(screen.getByText('my-app')).toBeTruthy()
    })
    expect(screen.getByTestId('project-branch').textContent).toContain('develop')
  })

  it('项目/分支触发器的视觉框就是可点按钮本身', async () => {
    state.projects = [{ id: 'p1', name: 'my-app', gitBranch: 'develop' }]
    await renderAtProject('p1')

    await waitFor(() => expect(screen.getByTestId('project-branch')).toBeTruthy())

    for (const testid of ['project-dropdown-trigger', 'project-branch']) {
      const inner = screen.getByTestId(testid)
      const triggerBtn = inner.closest('button') as HTMLElement | null
      expect(triggerBtn).not.toBeNull()
      expect(triggerBtn?.contains(inner)).toBe(true)
    }
  })

  it('无项目上下文时不渲染项目指示器', async () => {
    await renderAt('/')
    expect(screen.queryByTestId('project-indicator')).toBeNull()
  })

  it('项目列表读取失败时显示原因与重试，且提交入口不消失', async () => {
    state.projects = undefined
    state.isError = true
    state.error = new Error('数据库被占用')
    await renderAtProject('p1')

    await waitFor(() => {
      expect(screen.getByTestId('project-name-failed').textContent).toContain('项目信息读取失败')
    })
    expect(screen.queryByText('默认工作区')).toBeNull()
    expect(screen.getByTestId('project-list-error').textContent).toContain('数据库被占用')
    expect(screen.getByTestId('project-list-error').getAttribute('role')).toBe('alert')
    expect(screen.getByTestId('git-commit-btn')).toBeTruthy()

    fireEvent.click(screen.getByTestId('project-retry'))
    expect(state.refetch).toHaveBeenCalled()
  })

  it('项目列表仍在读取时不谎报「默认工作区」', async () => {
    state.projects = undefined
    state.isLoading = true
    await renderAtProject('p1')

    await waitFor(() => {
      expect(screen.getByTestId('project-indicator')).toBeTruthy()
    })
    expect(screen.queryByText('默认工作区')).toBeNull()
    expect(screen.getByTestId('git-commit-btn')).toBeTruthy()
  })

  it('确实不在项目列表里时才显示「默认工作区」', async () => {
    state.projects = []
    await renderAtProject('p1')

    await waitFor(() => {
      expect(screen.getByText('默认工作区')).toBeTruthy()
    })
  })

  it('hover 分支名 title 展示最后一次提交 message', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitLastCommit as ReturnType<typeof vi.fn>).mockResolvedValue({
      commit: {
        subject: 'feat: add login page',
        hash: 'abc1234',
        author: 'Alice',
        date: '2 hours ago',
      },
    })

    await renderAtProject('p1')
    await waitFor(() => {
      const label = screen.getByTestId('project-branch')
      expect(label.getAttribute('title')).toContain('feat: add login page')
      expect(label.getAttribute('title')).toContain('abc1234')
    })
  })

  it('无提交记录时分支名 title 不展示', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitLastCommit as ReturnType<typeof vi.fn>).mockResolvedValue({ commit: null })

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('project-branch').textContent).toContain('main')
    })
    expect(screen.getByTestId('project-branch').getAttribute('title')).toBeNull()
  })

  it('无 git 分支时不渲染分支标签', async () => {
    state.projects = [{ id: 'p1', name: 'proj', gitBranch: null }]
    await renderAtProject('p1')

    await waitFor(() => {
      expect(screen.getByText('proj')).toBeTruthy()
    })
    expect(screen.queryByTestId('project-branch')).toBeNull()
  })

  it('点击项目名展开下拉，列出所有项目', async () => {
    state.projects = [
      { id: 'p1', name: 'proj-a', gitBranch: 'main' },
      { id: 'p2', name: 'proj-b', gitBranch: 'develop' },
    ]
    await renderAtProject('p1')

    expect(screen.queryByText('proj-b')).toBeNull()

    fireEvent.click(screen.getByTestId('project-dropdown-trigger'))

    await waitFor(() => {
      expect(screen.getByText('proj-b')).toBeTruthy()
    })
    expect(screen.getByTestId('project-dropdown-item-p1').textContent).toContain('\u2713')
  })

  it('点击下拉中的项目导航到该项目的路由', async () => {
    state.projects = [
      { id: 'p1', name: 'proj-a', gitBranch: 'main' },
      { id: 'p2', name: 'proj-b', gitBranch: 'develop' },
    ]
    await renderAtProject('p1')

    fireEvent.click(screen.getByTestId('project-dropdown-trigger'))
    await waitFor(() => {
      expect(screen.getByTestId('project-dropdown-item-p2')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('project-dropdown-item-p2'))

    await waitFor(() => {
      expect(screen.queryByTestId('project-dropdown-item-p2')).toBeNull()
    })
  })

  it('点击"添加项目"打开对话框', async () => {
    await renderAtProject('p1')

    fireEvent.click(screen.getByTestId('project-dropdown-trigger'))
    await waitFor(() => {
      expect(screen.getByTestId('project-dropdown-add')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('project-dropdown-add'))
    expect(screen.getByTestId('add-project-dialog')).toBeTruthy()
  })

  it('点击分支名展开下拉，列出本地分支', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({
      branches: [
        { name: 'main', current: true, lastSubject: 'init' },
        { name: 'develop', current: false, lastSubject: 'wip' },
      ],
    })

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))

    await waitFor(() => {
      expect(screen.getByTestId('branch-dropdown-item-develop')).toBeTruthy()
    })
    expect(screen.getByTestId('branch-dropdown-item-main').textContent).toContain('\u2713')
  })

  it('点击非当前分支调用 gitCheckout API', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({
      branches: [
        { name: 'main', current: true, lastSubject: null },
        { name: 'develop', current: false, lastSubject: null },
      ],
    })

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))

    await waitFor(() => {
      expect(screen.getByTestId('branch-dropdown-item-develop')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('branch-dropdown-item-develop'))

    await waitFor(() => {
      expect(fileAPI.gitCheckout).toHaveBeenCalledWith('p1', 'develop')
    })
  })

  it('当前分支项 disabled 不可点击', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({
      branches: [{ name: 'main', current: true, lastSubject: null }],
    })

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))

    await waitFor(() => {
      expect(screen.getByTestId('branch-dropdown-item-main')).toBeTruthy()
    })
    const item = screen
      .getByTestId('branch-dropdown-item-main')
      .closest('button') as HTMLButtonElement
    expect(item.disabled).toBe(true)
  })

  it('输入新分支名并 Enter 调用 gitBranchCreate API', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({
      branches: [{ name: 'main', current: true, lastSubject: null }],
    })

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))

    await waitFor(() => {
      expect(screen.getByTestId('branch-new-input')).toBeTruthy()
    })

    const input = screen.getByTestId('branch-new-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'feature/x' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(fileAPI.gitBranchCreate).toHaveBeenCalledWith('p1', 'feature/x')
    })
    await waitFor(() => {
      expect((screen.getByTestId('branch-new-input') as HTMLInputElement).value).toBe('')
    })
  })

  it('创建分支失败时保留输入的分支名并就地报出原因', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({
      branches: [{ name: 'main', current: true, lastSubject: null }],
    })
    const gitBranchCreate = fileAPI.gitBranchCreate as ReturnType<typeof vi.fn>
    gitBranchCreate.mockRejectedValueOnce(new Error("branch 'feature/x' already exists"))

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))

    await waitFor(() => {
      expect(screen.getByTestId('branch-new-input')).toBeTruthy()
    })

    const input = screen.getByTestId('branch-new-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'feature/x' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    const err = await screen.findByTestId('branch-create-error')
    expect(err.textContent).toContain('already exists')
    expect(err.getAttribute('role')).toBe('alert')
    expect(input.value).toBe('feature/x')
    expect(input.disabled).toBe(false)
  })

  it('分支列表读取失败：给出后端原因与重试，重试成功后列出分支', async () => {
    const { fileAPI } = await import('@/services/file.js')
    const gitBranches = fileAPI.gitBranches as ReturnType<typeof vi.fn>
    gitBranches.mockRejectedValueOnce(new Error('git 仓库被另一个进程占用'))

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))

    const err = await screen.findByTestId('branch-list-error')
    expect(err.textContent).toContain('git 仓库被另一个进程占用')
    expect(err.getAttribute('role')).toBe('alert')
    expect(screen.queryByTestId('branch-list-empty')).toBeNull()
    expect(screen.queryByTestId('branch-dropdown-item-main')).toBeNull()

    gitBranches.mockResolvedValueOnce({
      branches: [
        { name: 'main', current: true, lastSubject: null },
        { name: 'develop', current: false, lastSubject: null },
      ],
    })
    fireEvent.click(screen.getByTestId('branch-list-retry'))

    await waitFor(() => {
      expect(screen.getByTestId('branch-dropdown-item-develop')).toBeTruthy()
    })
    expect(screen.queryByTestId('branch-list-error')).toBeNull()
  })

  it('分支列表真的为空时才说「没有其它本地分支」', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({ branches: [] })

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))

    expect(await screen.findByTestId('branch-list-empty')).toBeTruthy()
    expect(screen.queryByTestId('branch-list-error')).toBeNull()
  })

  it('无变更时提交按钮 disabled 且不高亮', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({})

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn')).toBeInTheDocument()
    })
    const btn = screen.getByTestId('git-commit-btn') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    expect(btn.getAttribute('data-has-changes')).toBeNull()
  })

  it('git-status 读取失败时不谎报「无变更」：按钮可点、点了重试而非提交', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('git boom'))

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').getAttribute('data-git-status-failed')).toBe(
        'true',
      )
    })
    const btn = screen.getByTestId('git-commit-btn') as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(fileAPI.gitStatus).toHaveBeenCalledTimes(2))
    expect(fileAPI.gitCommit).not.toHaveBeenCalled()
  })

  it('有未提交变更时提交按钮高亮（data-has-changes）', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'foo.ts': 'modified',
      'bar.ts': 'untracked',
    })

    await renderAtProject('p1')
    await waitFor(() => {
      const btn = screen.getByTestId('git-commit-btn')
      expect(btn.getAttribute('data-has-changes')).toBe('true')
    })
    const btn = screen.getByTestId('git-commit-btn') as HTMLButtonElement
    expect(btn.disabled).toBe(false)
  })

  it('只有 ignored 文件时提交按钮不高亮', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'node_modules/x.js': 'ignored',
    })

    await renderAtProject('p1')
    await waitFor(() => {
      const btn = screen.getByTestId('git-commit-btn')
      expect(btn.getAttribute('data-has-changes')).toBeNull()
    })
  })

  it('点击提交按钮调用 gitCommit API', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'foo.ts': 'modified',
    })
    ;(fileAPI.gitCommit as ReturnType<typeof vi.fn>).mockResolvedValue({
      committed: true,
      message: 'feat: update foo',
      hash: 'abc123',
      fileCount: 1,
    })

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').getAttribute('data-has-changes')).toBe('true')
    })

    fireEvent.click(screen.getByTestId('git-commit-btn'))

    await waitFor(() => {
      expect(fileAPI.gitCommit).toHaveBeenCalledWith('p1', undefined)
    })
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').textContent).toContain('已提交')
    })
  })

  it('提交成功后失效 git-last-commit（hover 提示不再停在提交前旧值）', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'foo.ts': 'modified',
    })
    ;(fileAPI.gitCommit as ReturnType<typeof vi.fn>).mockResolvedValue({
      committed: true,
      message: 'feat: update foo',
      hash: 'abc123',
      fileCount: 1,
    })

    await renderAtProject('p1')
    await waitFor(() => expect(fileAPI.gitLastCommit).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByTestId('git-commit-btn'))
    await waitFor(() => {
      expect(fileAPI.gitCommit).toHaveBeenCalledWith('p1', undefined)
    })

    await waitFor(() => expect(fileAPI.gitLastCommit).toHaveBeenCalledTimes(2))
  })

  it('提交失败时显示错误状态', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'foo.ts': 'modified',
    })
    ;(fileAPI.gitCommit as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('LLM error'))

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').getAttribute('data-has-changes')).toBe('true')
    })

    fireEvent.click(screen.getByTestId('git-commit-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').textContent).toContain('提交失败')
    })
  })

  it('LLM 检测到可疑文件时弹审查框，选「仍然提交」后调用 force 模式', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'foo.ts': 'modified',
    })
    ;(fileAPI.gitCommit as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        needsReview: true,
        message: 'feat: add config',
        suggestions: ['.env'],
      })
      .mockResolvedValueOnce({
        committed: true,
        message: 'feat: add config',
        hash: 'abc123',
        fileCount: 2,
      })

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').getAttribute('data-has-changes')).toBe('true')
    })

    fireEvent.click(screen.getByTestId('git-commit-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('commit-review-dialog')).toBeInTheDocument()
    })
    expect(screen.getByText('.env')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('commit-review-force'))

    await waitFor(() => {
      expect(fileAPI.gitCommit).toHaveBeenNthCalledWith(2, 'p1', {
        mode: 'force',
        message: 'feat: add config',
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').textContent).toContain('已提交')
    })
  })

  it('LLM 检测到可疑文件时选「加入 .gitignore」调用 append-ignore 模式', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'foo.ts': 'modified',
    })
    ;(fileAPI.gitCommit as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        needsReview: true,
        message: 'feat: add feature',
        suggestions: ['.env', 'dist/'],
      })
      .mockResolvedValueOnce({
        committed: true,
        message: 'feat: add feature',
        hash: 'def456',
        fileCount: 3,
      })

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').getAttribute('data-has-changes')).toBe('true')
    })

    fireEvent.click(screen.getByTestId('git-commit-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('commit-review-dialog')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('commit-review-ignore'))

    await waitFor(() => {
      expect(fileAPI.gitCommit).toHaveBeenNthCalledWith(2, 'p1', {
        mode: 'append-ignore',
        message: 'feat: add feature',
        suggestions: ['.env', 'dist/'],
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').textContent).toContain('已提交')
    })
  })

  it('审查框选「取消」关闭弹框不提交', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
      'foo.ts': 'modified',
    })
    ;(fileAPI.gitCommit as ReturnType<typeof vi.fn>).mockResolvedValue({
      needsReview: true,
      message: 'feat: x',
      suggestions: ['.env'],
    })

    await renderAtProject('p1')
    await waitFor(() => {
      expect(screen.getByTestId('git-commit-btn').getAttribute('data-has-changes')).toBe('true')
    })

    fireEvent.click(screen.getByTestId('git-commit-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('commit-review-dialog')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('commit-review-cancel'))

    await waitFor(() => {
      expect(screen.queryByTestId('commit-review-dialog')).toBeNull()
    })
    expect(fileAPI.gitCommit).toHaveBeenCalledTimes(1)
  })
})

describe('TopBar — 月成本徽标', () => {
  it('成本按十进制舍入展示（1.005 → $1.01，不显示 $1.00）', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockResolvedValue({
      priceCatalogVersion: 'test',
      totals: {
        inputTokens: 0,
        outputTokens: 0,
        cacheRead: 0,
        cost: 1.005,
        unknownCostCalls: 0,
        calls: 1,
      },
      currentMonth: {
        key: '2026-09',
        inputTokens: 0,
        outputTokens: 0,
        cacheRead: 0,
        cost: 1.005,
        unknownCostCalls: 0,
        calls: 1,
      },
      byMonth: [],
      byModel: [],
    })

    await renderAt('/')
    const badge = await screen.findByTestId('month-cost-badge')
    expect(badge.textContent).toBe('本月 $1.01')
  })

  it('用量读取失败时徽标显示不可用，不谎报 $0.00', async () => {
    const { usageAPI } = await import('@/services/usage.js')
    ;(usageAPI.summary as Mock).mockRejectedValue(new Error('usage summary 500'))

    await renderAt('/')
    const badge = await screen.findByTestId('month-cost-badge')
    await waitFor(() => {
      expect(badge.textContent).toContain('用量不可用')
    })
    expect(badge.textContent).not.toContain('$0')
  })
})

describe('TopBar — 分支切换失败提示', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.projects = [{ id: 'p1', name: 'proj', gitBranch: 'main' }]
    state.isLoading = false
    state.isError = false
    state.error = null
  })

  it('gitCheckout 失败时在顶栏显示原因，并说清「仍在原分支」', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({
      branches: [
        { name: 'main', current: true, lastSubject: null },
        { name: 'develop', current: false, lastSubject: null },
      ],
    })
    ;(fileAPI.gitCheckout as ReturnType<typeof vi.fn>).mockRejectedValueOnce({
      message: 'Your local changes would be overwritten by checkout',
    })

    state.projects = [{ id: 'p1', name: 'proj', gitBranch: 'main' }]
    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))
    await waitFor(() => {
      expect(screen.getByTestId('branch-dropdown-item-develop')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('branch-dropdown-item-develop'))

    const err = await screen.findByTestId('branch-checkout-error')
    expect(err.textContent).toContain('未能切到该分支')
    expect(err.textContent).toContain('Your local changes would be overwritten')
    expect(screen.getByTestId('project-branch').textContent).toContain('main')
    expect(err.getAttribute('title')).toContain('main')
  })

  it('下一次切换成功后清除错误提示', async () => {
    const { fileAPI } = await import('@/services/file.js')
    ;(fileAPI.gitBranches as ReturnType<typeof vi.fn>).mockResolvedValue({
      branches: [
        { name: 'main', current: true, lastSubject: null },
        { name: 'develop', current: false, lastSubject: null },
      ],
    })
    ;(fileAPI.gitCheckout as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce({ message: 'checkout failed' })
      .mockResolvedValueOnce({ branch: 'develop' })

    state.projects = [{ id: 'p1', name: 'proj', gitBranch: 'main' }]
    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))
    await waitFor(() => {
      expect(screen.getByTestId('branch-dropdown-item-develop')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('branch-dropdown-item-develop'))
    await screen.findByTestId('branch-checkout-error')

    fireEvent.click(screen.getByTestId('branch-dropdown-trigger'))
    await waitFor(() => {
      expect(screen.getByTestId('branch-dropdown-item-develop')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('branch-dropdown-item-develop'))

    await waitFor(() => {
      expect(screen.queryByTestId('branch-checkout-error')).toBeNull()
    })
  })
})

describe('TopBar — 删除项目失败提示', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.projects = [{ id: 'p1', name: 'proj', gitBranch: 'main' }]
    state.isLoading = false
    state.isError = false
    state.error = null
  })

  it('删除被 409 拒绝时弹层不关闭，原因为可见的 alert', async () => {
    const { projectAPI } = await import('@/services/project.js')
    ;(projectAPI.remove as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('项目下有 1 个打开的终端，请先关闭终端后再删除项目'),
    )

    await renderAtProject('p1')
    fireEvent.click(screen.getByTestId('project-dropdown-trigger'))
    await waitFor(() => expect(screen.getByTestId('delete-project')).toBeTruthy())
    fireEvent.click(screen.getByTestId('delete-project'))

    const input = await screen.findByTestId('danger-confirm-input')
    fireEvent.change(input, { target: { value: 'proj' } })
    fireEvent.click(screen.getByTestId('danger-confirm-btn'))

    const alert = await screen.findByTestId('danger-error')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toContain('打开的终端')
    expect(screen.getByTestId('danger-confirm-dialog')).toBeTruthy()
    expect(screen.getByTestId('project-indicator')).toBeTruthy()
  })
})
