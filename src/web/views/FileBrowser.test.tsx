import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileAPI } from '@/services/file.js'
import type { FileEntry } from '@/types/index.js'
import { FileBrowser } from '@/views/FileBrowser.js'

vi.mock('@/services/file.js', () => ({
  fileAPI: {
    list: vi.fn(),
    search: vi.fn(),
    gitStatus: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('../contexts/ReferenceContext.js', () => ({
  useFileReference: () => ({ insertFileReference: vi.fn() }),
}))

vi.mock('../hooks/useSession.js', () => ({
  useProjects: () => ({ data: [{ id: 'p1', name: 'proj' }] }),
}))

const ROOT_ENTRIES: FileEntry[] = [
  { name: 'src', type: 'directory' },
  { name: 'docs', type: 'directory' },
  { name: 'node_modules', type: 'directory' },
  { name: 'dist', type: 'directory' },
  { name: '.git', type: 'directory' },
  { name: 'package.json', type: 'file' },
]

afterEach(cleanup)

beforeEach(() => {
  vi.mocked(fileAPI.list).mockImplementation(async (dir: string) =>
    dir === '.' ? ROOT_ENTRIES : [],
  )
  vi.mocked(fileAPI.search).mockResolvedValue([])
  vi.mocked(fileAPI.gitStatus).mockResolvedValue({})
  vi.mocked(fileAPI.delete).mockResolvedValue({ path: '', trashed: true })
})

function renderBrowser() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <FileBrowser projectId="p1" onPick={vi.fn()} />
    </QueryClientProvider>,
  )
}

describe('FileBrowser 基础渲染', () => {
  it('渲染搜索框', async () => {
    renderBrowser()
    await waitFor(() => {
      expect(screen.getByTestId('file-search')).toBeInTheDocument()
    })
  })

  it('文件搜索框有可访问名称（不只靠 placeholder）', async () => {
    renderBrowser()
    const input = (await screen.findByTestId('file-search')) as HTMLElement
    const name =
      input.getAttribute('aria-label') ??
      document.querySelector(`label[for="${input.getAttribute('id')}"]`)?.textContent
    expect(name?.trim() ?? '').not.toBe('')
  })

  it('加载后不再渲染 commit 按钮（已移至 TopBar）', async () => {
    renderBrowser()
    await waitFor(() => {
      expect(screen.getByTestId('file-search')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('git-commit-btn')).toBeNull()
  })
})

describe('FileBrowser 树降噪（内置忽略清单）', () => {
  it('顶层默认隐藏 node_modules/dist/.git 等噪音目录', async () => {
    renderBrowser()
    await waitFor(() => {
      expect(screen.getByTestId('node-src')).toBeInTheDocument()
    })
    expect(screen.getByTestId('node-docs')).toBeInTheDocument()
    expect(screen.getByTestId('node-package.json')).toBeInTheDocument()
    expect(screen.queryByTestId('node-node_modules')).toBeNull()
    expect(screen.queryByTestId('node-dist')).toBeNull()
    expect(screen.queryByTestId('node-.git')).toBeNull()
  })

  it('点击「显示隐藏目录」开关找回噪音目录', async () => {
    renderBrowser()
    await waitFor(() => {
      expect(screen.getByTestId('node-src')).toBeInTheDocument()
    })
    const toggle = screen.getByTestId('toggle-hidden-dirs')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByTestId('node-node_modules')).toBeInTheDocument()
    expect(screen.getByTestId('node-dist')).toBeInTheDocument()
    expect(screen.getByTestId('node-.git')).toBeInTheDocument()
    expect(screen.getByTestId('node-src')).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(screen.queryByTestId('node-node_modules')).toBeNull()
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
  })
})

describe('FileBrowser 搜索结果语义', () => {
  it('搜索结果渲染为带 aria-label 的 list，行为 listitem', async () => {
    vi.mocked(fileAPI.search).mockResolvedValue([
      { path: 'src/a.ts', type: 'file' },
      { path: 'src/b.ts', type: 'file' },
    ])
    renderBrowser()
    fireEvent.change(screen.getByTestId('file-search'), { target: { value: '.ts' } })
    await waitFor(() => {
      expect(screen.getByText('src/a.ts')).toBeInTheDocument()
    })
    const list = screen.getByRole('list', { name: '搜索结果' })
    expect(list).toBeInTheDocument()
    expect(list.querySelectorAll('li').length).toBe(2)
    expect(screen.getAllByRole('listitem').length).toBe(2)
    expect(screen.getByTestId('search-mention-src/a.ts')).toBeInTheDocument()
    expect(screen.getByTestId('search-delete-src/a.ts')).toBeInTheDocument()
  })

  it('点搜索结果里的目录行回到文件树并展开定位，不打开预览', async () => {
    const onPick = vi.fn()
    vi.mocked(fileAPI.search).mockResolvedValue([
      { path: 'src', type: 'directory' },
      { path: 'src/cli', type: 'directory' },
      { path: 'src/a.ts', type: 'file' },
    ])
    vi.mocked(fileAPI.list).mockImplementation(async (dir: string) =>
      dir === '.'
        ? ROOT_ENTRIES
        : dir === 'src'
          ? [
              { name: 'a.ts', type: 'file' },
              { name: 'cli', type: 'directory' },
            ]
          : dir === 'src/cli'
            ? [{ name: 'index.ts', type: 'file' }]
            : [],
    )
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    render(
      <QueryClientProvider client={qc}>
        <FileBrowser projectId="p1" onPick={onPick} />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('node-src')).toBeInTheDocument())
    fireEvent.change(screen.getByTestId('file-search'), { target: { value: 'src' } })
    await waitFor(() => expect(screen.getByTestId('file-src')).toBeInTheDocument())

    fireEvent.click(screen.getByTestId('file-src/cli'))

    await waitFor(() => expect(screen.getByRole('tree', { name: '项目文件树' })).toBeTruthy())
    expect(screen.queryByRole('list', { name: '搜索结果' })).toBeNull()
    expect(screen.getByTestId('toggle-src')).toBeTruthy()
    expect(screen.getByTestId('node-src/cli')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('index.ts')).toBeTruthy())
    expect(onPick).not.toHaveBeenCalled()
    expect(vi.mocked(fileAPI.list)).toHaveBeenCalledWith('src/cli', 'p1')
  })

  it('单字符查询也进入搜索结果分支（不再回落到整棵树）', async () => {
    vi.mocked(fileAPI.search).mockResolvedValue([{ path: 'src/a.ts', type: 'file' }])
    renderBrowser()
    fireEvent.change(screen.getByTestId('file-search'), { target: { value: 's' } })

    await waitFor(
      () => {
        expect(vi.mocked(fileAPI.search)).toHaveBeenCalledWith('s', 'p1')
      },
      { timeout: 2000 },
    )
    expect(screen.getByRole('list', { name: '搜索结果' })).toBeInTheDocument()
    expect(screen.getByText('src/a.ts')).toBeInTheDocument()
    expect(screen.queryByTestId('node-src')).toBeNull()
  })
})

describe('FileBrowser 读失败态', () => {
  it('根目录列出失败时展示原因与重试，而不是永远「加载中…」', async () => {
    vi.mocked(fileAPI.list).mockRejectedValueOnce({ message: '后端 500' })
    renderBrowser()

    const err = await screen.findByTestId('file-tree-error')
    expect(err.textContent).toContain('文件加载失败')
    expect(err.textContent).toContain('后端 500')
    expect(screen.queryByText('加载中…')).toBeNull()
  })

  it('点重试后重新拉取根目录并渲染出文件树', async () => {
    vi.mocked(fileAPI.list).mockRejectedValueOnce({ message: '后端 500' })
    renderBrowser()
    await screen.findByTestId('file-tree-error')

    fireEvent.click(screen.getByTestId('file-tree-retry'))
    await waitFor(() => {
      expect(screen.getByTestId('node-src')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('file-tree-error')).toBeNull()
  })

  it('搜索失败展示原因与重试，而不是「无匹配文件」', async () => {
    vi.mocked(fileAPI.search).mockRejectedValueOnce({ message: '扫描超时' })
    renderBrowser()
    fireEvent.change(screen.getByTestId('file-search'), { target: { value: 'zzz' } })

    const err = await screen.findByTestId('file-search-error', {}, { timeout: 2000 })
    expect(err.textContent).toContain('搜索失败')
    expect(err.textContent).toContain('扫描超时')
    expect(screen.queryByText('无匹配文件')).toBeNull()
  })

  it('搜索重试成功后回到结果列表', async () => {
    vi.mocked(fileAPI.search)
      .mockRejectedValueOnce({ message: '扫描超时' })
      .mockResolvedValue([{ path: 'src/a.ts', type: 'file' }])
    renderBrowser()
    fireEvent.change(screen.getByTestId('file-search'), { target: { value: 'a' } })
    await screen.findByTestId('file-search-error', {}, { timeout: 2000 })

    fireEvent.click(screen.getByTestId('file-search-retry'))
    await waitFor(() => {
      expect(screen.getByText('src/a.ts')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('file-search-error')).toBeNull()
  })
})

describe('FileBrowser 子目录加载失败', () => {
  it('展开失败时给出原因与重试，而不是「（空）」', async () => {
    vi.mocked(fileAPI.list)
      .mockResolvedValueOnce(ROOT_ENTRIES)
      .mockRejectedValueOnce({ message: 'EACCES: permission denied' })
    renderBrowser()
    await screen.findByTestId('node-src')
    fireEvent.click(screen.getByTestId('toggle-src'))

    const err = await screen.findByTestId('load-error-src')
    expect(err.textContent).toContain('EACCES: permission denied')
    expect(screen.queryByText('（空）')).toBeNull()
  })

  it('点重试重新拉取该目录，成功后就地渲染出子项', async () => {
    vi.mocked(fileAPI.list)
      .mockResolvedValueOnce(ROOT_ENTRIES)
      .mockRejectedValueOnce({ message: 'EACCES: permission denied' })
      .mockResolvedValueOnce([{ name: 'a.ts', type: 'file' }])
    renderBrowser()
    await screen.findByTestId('node-src')
    fireEvent.click(screen.getByTestId('toggle-src'))
    await screen.findByTestId('load-error-src')

    fireEvent.click(screen.getByTestId('load-retry-src'))
    await waitFor(() => {
      expect(screen.getByTestId('node-src/a.ts')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('load-error-src')).toBeNull()
  })
})

describe('FileBrowser 删除确认', () => {
  async function openDeleteConfirm() {
    renderBrowser()
    await screen.findByTestId('node-package.json')
    fireEvent.click(screen.getByTestId('delete-package.json'))
  }

  it('点 🗑 先弹确认层，未确认前不发删除请求', async () => {
    await openDeleteConfirm()

    const dialog = screen.getByTestId('file-delete-dialog')
    expect(dialog.textContent).toContain('package.json')
    expect(dialog.textContent).toContain('回收站')
    expect(fileAPI.delete).not.toHaveBeenCalled()
  })

  it('确认后才发删除请求，成功后节点从树里消失、确认层关闭', async () => {
    await openDeleteConfirm()
    fireEvent.click(screen.getByTestId('file-delete-confirm'))

    await waitFor(() => {
      expect(fileAPI.delete).toHaveBeenCalledWith('package.json', 'p1')
    })
    await waitFor(() => {
      expect(screen.queryByTestId('node-package.json')).toBeNull()
    })
    expect(screen.queryByTestId('file-delete-dialog')).toBeNull()
  })

  it('取消不发删除请求，节点仍在', async () => {
    await openDeleteConfirm()
    fireEvent.click(screen.getByTestId('file-delete-cancel'))

    expect(fileAPI.delete).not.toHaveBeenCalled()
    expect(screen.queryByTestId('file-delete-dialog')).toBeNull()
    expect(screen.getByTestId('node-package.json')).toBeInTheDocument()
  })

  it('删除失败时把后端原因显示在确认层里（role=alert），节点不被移除', async () => {
    vi.mocked(fileAPI.delete).mockRejectedValueOnce({ message: 'File not found' })
    await openDeleteConfirm()
    fireEvent.click(screen.getByTestId('file-delete-confirm'))

    const err = await screen.findByTestId('file-delete-error')
    expect(err.getAttribute('role')).toBe('alert')
    expect(err.textContent).toContain('File not found')
    expect(screen.getByTestId('file-delete-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('node-package.json')).toBeInTheDocument()
  })
})

describe('FileBrowser 切项目复位', () => {
  function renderSwitchable(initialProjectId: string, onDelete?: (path: string) => void) {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const ui = (projectId: string) => (
      <QueryClientProvider client={qc}>
        <FileBrowser projectId={projectId} onPick={vi.fn()} onDelete={onDelete} />
      </QueryClientProvider>
    )
    const view = render(ui(initialProjectId))
    return (projectId: string) => view.rerender(ui(projectId))
  }

  it('切项目后删除确认弹层关闭——确认键不会再删到新项目里的同路径文件', async () => {
    const switchTo = renderSwitchable('p1')
    await screen.findByTestId('node-package.json')
    fireEvent.click(screen.getByTestId('delete-package.json'))
    expect(screen.getByTestId('file-delete-dialog')).toBeInTheDocument()

    switchTo('p2')

    await waitFor(() => expect(screen.queryByTestId('file-delete-dialog')).toBeNull())
    expect(fileAPI.delete).not.toHaveBeenCalled()
  })

  it('切项目后搜索词复位——不再用上一个项目的词搜新项目', async () => {
    vi.mocked(fileAPI.search).mockResolvedValue([{ path: 'src/a.ts', type: 'file' }])
    const switchTo = renderSwitchable('p1')
    fireEvent.change(await screen.findByTestId('file-search'), { target: { value: 'src' } })
    await screen.findByTestId('file-src/a.ts')

    switchTo('p2')

    await waitFor(() => {
      expect((screen.getByTestId('file-search') as HTMLInputElement).value).toBe('')
    })
    expect(screen.queryByRole('list', { name: '搜索结果' })).toBeNull()
    expect(screen.getByTestId('node-package.json')).toBeInTheDocument()
  })

  it('切换项目后在途返回的目录列表不并进新项目的树', async () => {
    let resolveSrc: ((entries: FileEntry[]) => void) | undefined
    vi.mocked(fileAPI.list).mockImplementation((dir: string) => {
      if (dir === '.') return Promise.resolve(ROOT_ENTRIES)
      if (dir === 'src') {
        return new Promise<FileEntry[]>((resolve) => {
          resolveSrc = resolve
        })
      }
      return Promise.resolve([])
    })

    const switchTo = renderSwitchable('p1')
    await screen.findByTestId('node-src')
    fireEvent.click(screen.getByTestId('node-src'))

    switchTo('p2')
    await waitFor(() => expect(fileAPI.list).toHaveBeenCalledWith('.', 'p2'))

    expect(resolveSrc).toBeDefined()
    resolveSrc?.([{ name: 'only-in-p1.ts', type: 'file' }])

    await waitFor(() => expect(screen.getByTestId('node-src')).toBeInTheDocument())
    expect(screen.queryByTestId('node-src/only-in-p1.ts')).toBeNull()
    expect(fileAPI.list).not.toHaveBeenCalledWith('src', 'p2')
  })

  it('删除在途时切项目：成功后不动新项目的树、不对新项目触发 onDelete', async () => {
    let resolveDelete: ((v: { path: string; trashed: boolean }) => void) | undefined
    vi.mocked(fileAPI.delete).mockReturnValue(
      new Promise((resolve) => {
        resolveDelete = resolve
      }),
    )
    const onDelete = vi.fn()
    const switchTo = renderSwitchable('p1', onDelete)

    await screen.findByTestId('node-package.json')
    fireEvent.click(screen.getByTestId('delete-package.json'))
    fireEvent.click(screen.getByTestId('file-delete-confirm'))
    await waitFor(() => expect(fileAPI.delete).toHaveBeenCalledWith('package.json', 'p1'))

    switchTo('p2')
    await screen.findByTestId('node-package.json')

    await act(async () => {
      resolveDelete?.({ path: 'package.json', trashed: true })
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(screen.getByTestId('node-package.json')).toBeInTheDocument()
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('reveal 定位在途切项目：循环不得用旧闭包把旧项目的深层目录写进新项目的树', async () => {
    let resolveP1Src: ((entries: FileEntry[]) => void) | undefined
    vi.mocked(fileAPI.list).mockImplementation(async (dir: string, projectId?: string) => {
      if (dir === '.') return ROOT_ENTRIES
      if (dir === 'src' && projectId === 'p1') {
        return new Promise<FileEntry[]>((resolve) => {
          resolveP1Src = resolve
        })
      }
      if (dir === 'src' && projectId === 'p2') {
        return [
          { name: 'nested', type: 'directory' },
          { name: 'b.ts', type: 'file' },
        ]
      }
      if (dir === 'src/nested' && projectId === 'p1')
        return [{ name: 'only-in-p1.ts', type: 'file' }]
      if (dir === 'src/nested' && projectId === 'p2')
        return [{ name: 'only-in-p2.ts', type: 'file' }]
      return []
    })
    vi.mocked(fileAPI.search).mockResolvedValue([{ path: 'src/nested', type: 'directory' }])

    const switchTo = renderSwitchable('p1')
    await screen.findByTestId('node-src')
    fireEvent.change(await screen.findByTestId('file-search'), { target: { value: 'nest' } })
    fireEvent.click(await screen.findByTestId('file-src/nested'))
    await waitFor(() => expect(resolveP1Src).toBeDefined())

    switchTo('p2')
    await screen.findByTestId('node-src')
    fireEvent.click(screen.getByTestId('node-src'))
    await screen.findByTestId('node-src/nested')

    await act(async () => {
      resolveP1Src?.([{ name: 'nested', type: 'directory' }])
      await new Promise((r) => setTimeout(r, 0))
    })

    expect(fileAPI.list).not.toHaveBeenCalledWith('src/nested', 'p1')
    fireEvent.click(screen.getByTestId('node-src/nested'))
    await screen.findByTestId('node-src/nested/only-in-p2.ts')
    expect(screen.queryByTestId('node-src/nested/only-in-p1.ts')).toBeNull()
  })
})
