import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { createRoutes, MemoryRouter, TypedLink, View } from '@native-router/react'
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type FileChangeGuard,
  type FileSelection,
  FileSelectionContext,
} from '@/contexts/FileSelectionContext.js'
import { ReferenceContext } from '@/contexts/ReferenceContext.js'
import { ThemeProvider } from '@/contexts/ThemeContext.js'
import type { AppPaths } from '@/routes.js'
import { makeQueryClient } from '@/test-utils.js'
import { computeLineRange, FilePreview } from '@/views/FilePreview.js'

vi.mock('../components/CodeEditor.js', () => ({
  CodeEditor: ({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) => (
    <div data-testid="code-editor">
      <button type="button" data-testid="mock-dirty" onClick={() => onDirtyChange?.(true)}>
        标记脏
      </button>
    </div>
  ),
}))

function fetchMock(content: string) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ path: 'x', content }),
    text: async () => JSON.stringify({ path: 'x', content }),
  })
}

const previewTestRoutes = createRoutes({
  children: [
    { path: '/projects/:projectId', component: () => ChatRouteProbe },
    { path: '/projects/:projectId/sessions/:sessionId', component: () => SessionRouteProbe },
    { path: '/projects/:projectId/settings', component: () => SettingsRouteProbe },
  ],
})

function ChatRouteProbe() {
  return <div data-testid="chat-route" />
}

function SessionRouteProbe() {
  return <div data-testid="session-route" />
}

function SettingsRouteProbe() {
  return <div data-testid="settings-route" />
}

const ENTRY_CHAT = '/projects/p1'
const ENTRY_SESSION = '/projects/p1/sessions/s1'

const baseSelection: FileSelection = {
  selectedFile: null,
  openFile: () => {},
  closeFile: () => {},
}

function PreviewProviders({
  children,
  selection,
  entry = ENTRY_CHAT,
}: {
  children: React.ReactNode
  selection?: Partial<FileSelection>
  entry?: string
}) {
  const qc = makeQueryClient()
  return (
    <MemoryRouter routes={previewTestRoutes} initialEntries={[entry]}>
      <QueryClientProvider client={qc}>
        <FileSelectionContext.Provider value={{ ...baseSelection, ...selection }}>
          <View />
          {children}
        </FileSelectionContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

function withClient(ui: React.ReactNode, closeFile = () => {}) {
  render(<PreviewProviders selection={{ selectedFile: null, closeFile }}>{ui}</PreviewProviders>)
}

function renderWithHeldClient(
  client: QueryClient,
  selection: Partial<FileSelection>,
  node: React.ReactNode,
) {
  return render(
    <MemoryRouter routes={previewTestRoutes} initialEntries={[ENTRY_CHAT]}>
      <QueryClientProvider client={client}>
        <FileSelectionContext.Provider value={{ ...baseSelection, ...selection }}>
          <View />
          {node}
        </FileSelectionContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

function renderPreview(
  selection: Partial<FileSelection>,
  node: React.ReactNode,
  entry = ENTRY_CHAT,
) {
  return render(
    <PreviewProviders selection={selection} entry={entry}>
      {node}
    </PreviewProviders>,
  )
}

async function renderWithReferences() {
  const insertSnippetReference = vi.fn()
  const insertFileReference = vi.fn()
  vi.stubGlobal('fetch', fetchMock('hello world\nsecond line'))
  renderPreview(
    { selectedFile: 'notes.txt' },
    <ThemeProvider>
      <ReferenceContext.Provider
        value={{
          api: {
            insertFileReference,
            insertSnippetReference,
            insertTerminalReference: vi.fn(),
          },
          setApi: () => {},
        }}
      >
        <FilePreview projectId="p1" path="notes.txt" />
      </ReferenceContext.Provider>
    </ThemeProvider>,
  )
  await waitFor(() => {
    expect(screen.getByTestId('preview-path').textContent).toBe('notes.txt')
  })
  const scrollArea = screen.getByTestId('preview-content')
  return { insertFileReference, insertSnippetReference, scrollArea }
}

function stubTextSelection(scrollArea: HTMLElement) {
  const mockRange = {
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 50 }),
    commonAncestorContainer: scrollArea,
  }
  vi.stubGlobal('getSelection', () => ({
    isCollapsed: false,
    rangeCount: 1,
    toString: () => 'hello world',
    getRangeAt: () => mockRange,
    removeAllRanges: () => {},
  }))
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('FilePreview', () => {
  it('渲染 markdown 文件', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ path: 'a.md', content: '# Title' }),
        text: async () => JSON.stringify({ path: 'a.md', content: '# Title' }),
      }),
    )
    withClient(<FilePreview projectId="p1" path="a.md" />)
    await waitFor(() => {
      expect(screen.getByText('加载中…')).toBeTruthy()
    })
  })

  it('渲染音频文件为内联播放器', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ path: 'song.mp3', content: '' }),
        text: async () => JSON.stringify({ path: 'song.mp3', content: '' }),
      }),
    )
    withClient(<FilePreview projectId="p1" path="song.mp3" />)
    const audio = document.querySelector('audio')
    expect(audio).toBeTruthy()
    expect(audio?.getAttribute('src')).toContain('/api/files/song.mp3/raw')
  })

  it('渲染视频文件为内联播放器', async () => {
    withClient(<FilePreview projectId="p1" path="clip.mp4" />)
    const video = document.querySelector('video')
    expect(video).toBeTruthy()
    expect(video?.getAttribute('src')).toContain('/api/files/clip.mp4/raw')
  })

  it('图片 src 指向 /raw 端点', async () => {
    withClient(<FilePreview projectId="p1" path="a.png" />)
    const img = document.querySelector('img')
    expect(img).toBeTruthy()
    expect(img?.getAttribute('src')).toContain('/api/files/a.png/raw')
  })

  it('图片加载失败展示失败态与重试入口，重试换 URL 重新拉取', async () => {
    withClient(<FilePreview projectId="p1" path="a.png" />)
    const img = document.querySelector('img')
    expect(img).toBeTruthy()
    fireEvent.error(img as HTMLImageElement)

    const err = await screen.findByTestId('file-preview-error')
    expect(err.textContent).toContain('预览加载失败')
    const raw = screen.getByTestId('file-preview-raw-link') as HTMLAnchorElement
    expect(raw.getAttribute('href')).toContain('/api/files/a.png/raw')
    expect(document.querySelector('img')).toBeNull()

    fireEvent.click(screen.getByTestId('file-preview-retry'))
    const img2 = await waitFor(() => {
      const el = document.querySelector('img')
      expect(el).toBeTruthy()
      return el as HTMLImageElement
    })
    expect(img2.getAttribute('src')).toContain('_r=1')
    expect(screen.queryByTestId('file-preview-error')).toBeNull()
  })

  it('切换预览目标时复位媒体失败态', async () => {
    const { rerender } = renderPreview({}, <FilePreview projectId="p1" path="a.png" />)
    fireEvent.error(document.querySelector('img') as HTMLImageElement)
    expect(await screen.findByTestId('file-preview-error')).toBeTruthy()

    rerender(
      <PreviewProviders selection={{}} entry={ENTRY_CHAT}>
        <FilePreview projectId="p1" path="b.png" />
      </PreviewProviders>,
    )
    const img = await waitFor(() => {
      const el = document.querySelector('img')
      expect(el).toBeTruthy()
      return el as HTMLImageElement
    })
    expect(img.getAttribute('src')).toContain('/api/files/b.png/raw')
    expect(screen.queryByTestId('file-preview-error')).toBeNull()
  })

  it('PDF 用 <object>（失败时可回退），不再是拿不到 error 的 <embed>', async () => {
    withClient(<FilePreview projectId="p1" path="doc.pdf" />)
    const obj = document.querySelector('object')
    expect(obj).toBeTruthy()
    expect(obj?.getAttribute('data')).toContain('/api/files/doc.pdf/raw')
    expect(document.querySelector('embed')).toBeNull()
    expect(document.querySelector('[data-testid="pdf-fallback"]')).toBeTruthy()
  })

  it('二进制文件：只读态 + 原始文件入口，不渲染可编辑编辑器', async () => {
    const errBody = {
      error: { code: 'BINARY_FILE', message: '这是二进制文件，不能以文本方式显示或编辑' },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 415,
        statusText: 'Unsupported Media Type',
        json: async () => errBody,
        text: async () => JSON.stringify(errBody),
        clone: () => ({ json: async () => errBody }),
      }),
    )
    withClient(<FilePreview projectId="p1" path="blob.zip" />)

    await waitFor(() => expect(screen.getByTestId('file-preview-binary')).toBeTruthy())
    expect(screen.queryByTestId('code-editor')).toBeNull()
    expect(screen.queryByTestId('file-preview-error')).toBeNull()
    const link = screen.getByTestId('file-preview-binary-link') as HTMLAnchorElement
    expect(link.getAttribute('href')).toContain('/api/files/blob.zip/raw')
  })

  it('读取失败展示失败态与后端 message，而不是「无内容」', async () => {
    const errBody = { error: { code: 'NOT_FOUND', message: '文件不存在：a.ts' } }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => errBody,
        text: async () => JSON.stringify(errBody),
        clone: () => ({ json: async () => errBody }),
      }),
    )
    withClient(<FilePreview projectId="p1" path="a.ts" />)
    await waitFor(() => {
      expect(screen.getByTestId('file-preview-error')).toBeTruthy()
    })
    expect(screen.queryByText('无内容')).toBeNull()
    expect(screen.getByText('文件读取失败')).toBeTruthy()
    expect(screen.getByText('文件不存在：a.ts')).toBeTruthy()
    expect(screen.queryByText('[object Object]')).toBeNull()
  })

  it('失败态「重试」重新发起读取', async () => {
    const errBody = { error: { code: 'INTERNAL', message: '磁盘读取失败' } }
    const fetchStub = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      json: async () => errBody,
      text: async () => JSON.stringify(errBody),
      clone: () => ({ json: async () => errBody }),
    })
    vi.stubGlobal('fetch', fetchStub)
    withClient(<FilePreview projectId="p1" path="a.ts" />)
    await waitFor(() => {
      expect(screen.getByTestId('file-preview-retry')).toBeTruthy()
    })
    const callsBefore = fetchStub.mock.calls.length
    fireEvent.click(screen.getByTestId('file-preview-retry'))
    await waitFor(() => {
      expect(fetchStub.mock.calls.length).toBeGreaterThan(callsBefore)
    })
  })

  it('已读到内容后后台重取失败：保留编辑器与未保存编辑，只给非破坏性提示', async () => {
    const errBody = { error: { code: 'INTERNAL', message: '磁盘读取失败' } }
    const okBody = { path: 'a.ts', content: 'const a = 1\n' }
    let fail = false
    const fetchStub = vi.fn().mockImplementation(async () =>
      fail
        ? new Response(JSON.stringify(errBody), {
            status: 500,
            statusText: 'Internal Server Error',
          })
        : new Response(JSON.stringify(okBody), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchStub)
    const closeFile = vi.fn()
    const qc = makeQueryClient()
    renderWithHeldClient(
      qc,
      { selectedFile: 'a.ts', closeFile },
      <FilePreview projectId="p1" path="a.ts" />,
    )
    await waitFor(() => expect(screen.getByTestId('code-editor')).toBeTruthy())
    fireEvent.click(screen.getByTestId('mock-dirty'))

    fail = true
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['file', 'a.ts', 'p1'] })
    })
    await waitFor(() => {
      expect(
        screen.queryByTestId('file-preview-refetch-error') ??
          screen.queryByTestId('file-preview-error'),
      ).toBeTruthy()
    })

    expect(screen.getByTestId('code-editor')).toBeTruthy()
    expect(screen.queryByTestId('file-preview-error')).toBeNull()
    expect(screen.queryByText('文件读取失败')).toBeNull()
    fireEvent.click(screen.getByLabelText('关闭预览'))
    expect(screen.getByTestId('discard-dialog')).toBeTruthy()
    expect(closeFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('discard-cancel'))

    const bar = screen.getByTestId('file-preview-refetch-error')
    expect(bar.textContent).toContain('磁盘读取失败')
    fail = false
    fireEvent.click(screen.getByTestId('file-preview-refetch-retry'))
    await waitFor(() => {
      expect(screen.queryByTestId('file-preview-refetch-error')).toBeNull()
    })
    expect(screen.getByTestId('code-editor')).toBeTruthy()
  })

  it('文件名含 ? 时 src 路径逐段编码（不被解析为 query）', async () => {
    withClient(<FilePreview projectId="p1" path="dir/a?b.png" />)
    const img = document.querySelector('img')
    expect(img?.getAttribute('src')).toContain('/api/files/dir/a%3Fb.png/raw')
  })

  it('文件名含 # 时 src 路径逐段编码（不被解析为 fragment）', async () => {
    withClient(<FilePreview projectId="p1" path="c#d.png" />)
    const img = document.querySelector('img')
    expect(img?.getAttribute('src')).toContain('/api/files/c%23d.png/raw')
  })

  it('P1：认证 token 存在时媒体 src 附加 ?token=（媒体元素无法携带 Authorization 头）', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k === 'c0de-auth-token' ? 'device-tok-123' : null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    })
    withClient(<FilePreview projectId="p1" path="a.png" />)
    const img = document.querySelector('img')
    const src = img?.getAttribute('src') ?? ''
    expect(src).toContain('/api/files/a.png/raw')
    expect(src).toContain('projectId=p1')
    expect(src).toContain(`token=${encodeURIComponent('device-tok-123')}`)
    renderPreview({ selectedFile: 'notes.txt' }, <FilePreview projectId="p1" path="notes.txt" />)
  })

  it('渲染 header 显示路径', async () => {
    vi.stubGlobal('fetch', fetchMock('# Title'))
    withClient(<FilePreview projectId="p1" path="readme.md" />)
    await waitFor(() => {
      expect(screen.getByTestId('preview-path').textContent).toBe('readme.md')
    })
  })

  it('点击关闭按钮调用 closeFile', async () => {
    const closeFile = vi.fn()
    vi.stubGlobal('fetch', fetchMock('# Title'))
    renderPreview(
      { selectedFile: 'readme.md', closeFile },
      <FilePreview projectId="p1" path="readme.md" />,
    )
    await waitFor(() => {
      expect(screen.getByLabelText('关闭预览')).toBeTruthy()
    })
    fireEvent.click(screen.getByLabelText('关闭预览'))
    expect(closeFile).toHaveBeenCalledOnce()
  })

  it('脏编辑点关闭弹出确认弹窗，取消后保留编辑内容', async () => {
    const closeFile = vi.fn()
    vi.stubGlobal('fetch', fetchMock('line1\nline2'))
    renderPreview(
      { selectedFile: 'notes.txt', closeFile },
      <FilePreview projectId="p1" path="notes.txt" />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('code-editor')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('mock-dirty'))
    fireEvent.click(screen.getByLabelText('关闭预览'))
    expect(screen.getByTestId('discard-dialog')).toBeTruthy()
    expect(screen.getByText('放弃未保存的修改？')).toBeTruthy()
    expect(closeFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('discard-cancel'))
    expect(screen.queryByTestId('discard-dialog')).toBeNull()
    expect(closeFile).not.toHaveBeenCalled()
    expect(screen.getByTestId('code-editor')).toBeTruthy()
    expect(screen.getByTestId('preview-path').textContent).toBe('notes.txt')
  })

  it('确认放弃未保存修改后才关闭预览', async () => {
    const closeFile = vi.fn()
    vi.stubGlobal('fetch', fetchMock('line1\nline2'))
    renderPreview(
      { selectedFile: 'notes.txt', closeFile },
      <FilePreview projectId="p1" path="notes.txt" />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('code-editor')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('mock-dirty'))
    fireEvent.click(screen.getByLabelText('关闭预览'))
    fireEvent.click(screen.getByTestId('discard-confirm'))
    expect(closeFile).toHaveBeenCalledOnce()
  })

  describe('未保存编辑时切换预览目标', () => {
    function renderWithGuard(path: string) {
      const closeFile = vi.fn()
      const openFile = vi.fn()
      const hooks: { guard: FileChangeGuard | null } = { guard: null }
      renderPreview(
        {
          selectedFile: path,
          openFile,
          closeFile,
          registerGuard: (fn) => {
            hooks.guard = fn
          },
        },
        <FilePreview projectId="p1" path={path} />,
      )
      return { hooks, closeFile, openFile }
    }

    it('脏编辑时切换被拦下：弹确认、不切换；取消后编辑仍在', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      const { hooks, openFile } = renderWithGuard('notes.txt')
      await screen.findByTestId('code-editor')
      expect(hooks.guard?.({ path: 'other.txt' })).toBe(true)
      expect(screen.queryByTestId('discard-dialog')).toBeNull()

      fireEvent.click(screen.getByTestId('mock-dirty'))
      await act(async () => {
        expect(hooks.guard?.({ path: 'other.txt' })).toBe(false)
      })
      expect(screen.getByTestId('discard-dialog')).toBeTruthy()
      expect(screen.getByText('放弃未保存的修改？')).toBeTruthy()
      expect(screen.getByText(/切换到「other.txt」/)).toBeTruthy()
      expect(openFile).not.toHaveBeenCalled()

      fireEvent.click(screen.getByTestId('discard-cancel'))
      expect(screen.queryByTestId('discard-dialog')).toBeNull()
      expect(openFile).not.toHaveBeenCalled()
      expect(screen.getByTestId('code-editor')).toBeTruthy()
      expect(screen.getByTestId('preview-path').textContent).toBe('notes.txt')
    })

    it('确认放弃后重放被拦下的切换', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      const { hooks, openFile } = renderWithGuard('notes.txt')
      await screen.findByTestId('code-editor')

      fireEvent.click(screen.getByTestId('mock-dirty'))
      await act(async () => {
        hooks.guard?.({ path: 'other.txt' })
      })
      fireEvent.click(screen.getByTestId('discard-confirm'))
      expect(openFile).toHaveBeenCalledWith('other.txt', undefined)
    })

    it('同一文件只换高亮范围（点 snippet pill）不弹确认', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      const { hooks } = renderWithGuard('notes.txt')
      await screen.findByTestId('code-editor')

      fireEvent.click(screen.getByTestId('mock-dirty'))
      expect(hooks.guard?.({ path: 'notes.txt', range: { start: 3, end: 5 } })).toBe(true)
      expect(screen.queryByTestId('discard-dialog')).toBeNull()
    })

    it('脏编辑时删除当前文件（关闭预览）也先确认', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      const { hooks, closeFile } = renderWithGuard('notes.txt')
      await screen.findByTestId('code-editor')

      fireEvent.click(screen.getByTestId('mock-dirty'))
      await act(async () => {
        expect(hooks.guard?.(null)).toBe(false)
      })
      expect(screen.getByTestId('discard-dialog')).toBeTruthy()
      expect(screen.getByText(/关闭预览将丢弃/)).toBeTruthy()

      fireEvent.click(screen.getByTestId('discard-cancel'))
      expect(closeFile).not.toHaveBeenCalled()
    })
  })

  describe('未保存编辑时应用内导航', () => {
    const TO_SETTINGS = (
      <TypedLink<AppPaths>
        to="/projects/:projectId/settings"
        params={{ projectId: 'p1' }}
        data-testid="to-settings"
      >
        设置
      </TypedLink>
    )
    const TO_OTHER_PROJECT = (
      <TypedLink<AppPaths>
        to="/projects/:projectId"
        params={{ projectId: 'p2' }}
        data-testid="to-other"
      >
        换项目
      </TypedLink>
    )

    it('非脏态：导航直接放行，不弹确认', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      renderPreview(
        { selectedFile: 'notes.txt' },
        <>
          <FilePreview projectId="p1" path="notes.txt" />
          {TO_SETTINGS}
        </>,
      )
      await screen.findByTestId('code-editor')
      expect(screen.getByTestId('chat-route')).toBeTruthy()

      fireEvent.click(screen.getByTestId('to-settings'))

      expect(screen.queryByTestId('preview-nav-discard-dialog')).toBeNull()
      await waitFor(() => expect(screen.getByTestId('settings-route')).toBeTruthy())
    })

    it('脏编辑时点「设置」：弹放弃确认，导航未提交', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      renderPreview(
        { selectedFile: 'notes.txt' },
        <>
          <FilePreview projectId="p1" path="notes.txt" />
          {TO_SETTINGS}
        </>,
      )
      await screen.findByTestId('code-editor')

      fireEvent.click(screen.getByTestId('mock-dirty'))
      fireEvent.click(screen.getByTestId('to-settings'))

      await waitFor(() => expect(screen.getByTestId('preview-nav-discard-dialog')).toBeTruthy())
      expect(screen.getByText(/离开当前页面将丢弃这些修改/)).toBeTruthy()
      expect(screen.queryByTestId('settings-route')).toBeNull()
      expect(screen.getByTestId('chat-route')).toBeTruthy()
    })

    it('选择「留下」：弹窗关闭并留在原页', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      renderPreview(
        { selectedFile: 'notes.txt' },
        <>
          <FilePreview projectId="p1" path="notes.txt" />
          {TO_SETTINGS}
        </>,
      )
      await screen.findByTestId('code-editor')

      fireEvent.click(screen.getByTestId('mock-dirty'))
      fireEvent.click(screen.getByTestId('to-settings'))
      await waitFor(() => expect(screen.getByTestId('preview-nav-discard-dialog')).toBeTruthy())

      fireEvent.click(screen.getByTestId('preview-nav-stay'))
      expect(screen.queryByTestId('preview-nav-discard-dialog')).toBeNull()
      expect(screen.queryByTestId('settings-route')).toBeNull()
      expect(screen.getByTestId('chat-route')).toBeTruthy()
      expect(screen.getByTestId('preview-path').textContent).toBe('notes.txt')
    })

    it('选择「离开」：重放被拦下的导航', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      renderPreview(
        { selectedFile: 'notes.txt' },
        <>
          <FilePreview projectId="p1" path="notes.txt" />
          {TO_SETTINGS}
        </>,
      )
      await screen.findByTestId('code-editor')

      fireEvent.click(screen.getByTestId('mock-dirty'))
      fireEvent.click(screen.getByTestId('to-settings'))
      await waitFor(() => expect(screen.getByTestId('preview-nav-discard-dialog')).toBeTruthy())

      fireEvent.click(screen.getByTestId('preview-nav-leave'))
      await waitFor(() => expect(screen.getByTestId('settings-route')).toBeTruthy())
    })

    it('切到另一个项目会拦下（面板随项目重建，改动会丢）', async () => {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      renderPreview(
        { selectedFile: 'notes.txt' },
        <>
          <FilePreview projectId="p1" path="notes.txt" />
          {TO_OTHER_PROJECT}
        </>,
        ENTRY_SESSION,
      )
      await screen.findByTestId('code-editor')

      fireEvent.click(screen.getByTestId('mock-dirty'))
      fireEvent.click(screen.getByTestId('to-other'))

      expect(screen.getByTestId('preview-nav-discard-dialog')).toBeTruthy()
    })
  })

  describe('未保存编辑时换页（面板位于 ChatPage 子树内）', () => {
    function ChatPageShell() {
      const [selectedFile, setSelectedFile] = useState<string | null>(null)
      return (
        <ThemeProvider>
          <FileSelectionContext.Provider
            value={{
              selectedFile,
              openFile: (path: string) => setSelectedFile(path),
              closeFile: () => setSelectedFile(null),
              registerGuard: undefined,
            }}
          >
            <button
              type="button"
              data-testid="open-file"
              onClick={() => setSelectedFile('notes.txt')}
            >
              打开文件
            </button>
            {selectedFile ? <FilePreview projectId="p1" path={selectedFile} /> : null}
          </FileSelectionContext.Provider>
        </ThemeProvider>
      )
    }

    const chatPageRoutes = createRoutes({
      children: [
        { path: '/projects/:projectId', component: () => ChatPageShell },
        { path: '/projects/:projectId/sessions/:sessionId', component: () => ChatPageShell },
      ],
    })

    function ShellLinks() {
      return (
        <>
          <TypedLink<AppPaths>
            to="/projects/:projectId/sessions/:sessionId"
            params={{ projectId: 'p1', sessionId: 's2' }}
            data-testid="to-s2"
          >
            另一个会话
          </TypedLink>
          <TypedLink<AppPaths>
            to="/projects/:projectId"
            params={{ projectId: 'p1' }}
            data-testid="to-draft"
          >
            新会话
          </TypedLink>
        </>
      )
    }

    async function mountDirtyPanel(entry: string) {
      vi.stubGlobal('fetch', fetchMock('line1\nline2'))
      render(
        <MemoryRouter routes={chatPageRoutes} initialEntries={[entry]}>
          <QueryClientProvider client={makeQueryClient()}>
            <ShellLinks />
            <View />
          </QueryClientProvider>
        </MemoryRouter>,
      )
      fireEvent.click(await screen.findByTestId('open-file'))
      await screen.findByTestId('code-editor')
      fireEvent.click(screen.getByTestId('mock-dirty'))
    }

    it('同一项目的会话页 ↔ 会话页不弹确认（路由 path 不变，ChatPage 不重建）', async () => {
      await mountDirtyPanel(ENTRY_SESSION)

      fireEvent.click(screen.getByTestId('to-s2'))

      expect(screen.queryByTestId('preview-nav-discard-dialog')).toBeNull()
      await waitFor(() => expect(screen.getByTestId('code-editor')).toBeTruthy())
      expect(screen.getByTestId('preview-path').textContent).toBe('notes.txt')
    })

    it('会话页 → 草稿页必须拦下：ChatPage 随路由 path 变化重建，未保存内容会被销毁', async () => {
      await mountDirtyPanel(ENTRY_SESSION)

      fireEvent.click(screen.getByTestId('to-draft'))

      await waitFor(() => expect(screen.getByTestId('preview-nav-discard-dialog')).toBeTruthy())
      expect(screen.getByTestId('code-editor')).toBeTruthy()
    })

    it('确认放弃后才放行到草稿页', async () => {
      await mountDirtyPanel(ENTRY_SESSION)

      fireEvent.click(screen.getByTestId('to-draft'))
      await waitFor(() => expect(screen.getByTestId('preview-nav-discard-dialog')).toBeTruthy())
      fireEvent.click(screen.getByTestId('preview-nav-leave'))

      await waitFor(() => expect(screen.queryByTestId('code-editor')).toBeNull())
      expect(screen.getByTestId('open-file')).toBeTruthy()
    })
  })

  it('选中文本后点击引用按钮调用 insertSnippetReference', async () => {
    const { insertSnippetReference, scrollArea } = await renderWithReferences()
    stubTextSelection(scrollArea)
    fireEvent.mouseUp(scrollArea)
    await waitFor(() => {
      expect(screen.getByTestId('quote-selection')).toBeVisible()
    })
    fireEvent.click(screen.getByTestId('quote-selection'))
    expect(insertSnippetReference).toHaveBeenCalledWith('notes.txt', 1, 1, 'hello world')
  })

  it('selectionchange 事件也能触发引用按钮（覆盖键盘选择场景）', async () => {
    const { insertSnippetReference, scrollArea } = await renderWithReferences()
    stubTextSelection(scrollArea)
    document.dispatchEvent(new Event('selectionchange'))
    await waitFor(() => {
      expect(screen.getByTestId('quote-selection')).toBeVisible()
    })
    fireEvent.click(screen.getByTestId('quote-selection'))
    expect(insertSnippetReference).toHaveBeenCalledWith('notes.txt', 1, 1, 'hello world')
  })

  it('编辑器已滚动（DOM 只含视口内行）时，引用行号按文档行号计算', async () => {
    const doc = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join('\n')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const origRect = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList?.contains('cm-content')) {
        return {
          top: -5000,
          bottom: 300,
          left: 0,
          right: 800,
          width: 800,
          height: 5300,
          x: 0,
          y: -5000,
          toJSON: () => {},
        } as DOMRect
      }
      return origRect.call(this)
    })
    const view = new EditorView({ state: EditorState.create({ doc }), parent: host })
    view.requestMeasure()
    await new Promise((resolve) => setTimeout(resolve, 50))
    const renderedTexts = Array.from(host.querySelectorAll('.cm-line')).map(
      (el) => el.textContent ?? '',
    )
    expect(renderedTexts).toContain('line 915')
    expect(renderedTexts).not.toContain('line 500')
    expect(renderedTexts.length).toBeLessThan(200)

    const target = Array.from(host.querySelectorAll('.cm-line')).find(
      (el) => el.textContent === 'line 915',
    )
    expect(target).toBeTruthy()
    const textNode = target?.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, 0)
    range.setEnd(textNode, textNode.length)

    expect(computeLineRange(host, range, doc, 'line 915')).toEqual({ start: 915, end: 915 })
    view.destroy()
  })
})
