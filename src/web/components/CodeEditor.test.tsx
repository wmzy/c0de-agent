import { undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodeEditor } from '@/components/CodeEditor.js'
import { ThemeProvider, useTheme } from '@/contexts/ThemeContext.js'
import { fileAPI } from '@/services/file.js'

vi.mock('@/services/file.js', () => ({
  fileAPI: {
    read: vi.fn(),
    write: vi.fn(),
  },
  fileKey: (path: string, projectId?: string) => ['file', path, projectId],
}))

function apiError(status: number, code: string, message: string): Error {
  return Object.assign(new Error(message), { status, code })
}

function ThemeToggle() {
  const { setMode, resolved } = useTheme()
  return (
    <button
      type="button"
      data-testid="theme-toggle"
      onClick={() => setMode(resolved === 'dark' ? 'light' : 'dark')}
    >
      切换主题
    </button>
  )
}

function renderEditor(props: { path: string; initial: string }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <ThemeToggle />
        <CodeEditor {...props} />
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

function liveView(container: HTMLElement): EditorView | null {
  const dom = container.querySelector('.cm-content')
  return dom ? EditorView.findFromDOM(dom as HTMLElement) : null
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('CodeEditor 未保存编辑保持', () => {
  it('切换主题保留未保存编辑与脏标记', async () => {
    const { container } = renderEditor({ path: 'a.ts', initial: 'disk-content' })
    await waitFor(() => expect(liveView(container)).toBeTruthy())

    const view = liveView(container)
    view?.dispatch({ changes: { from: 0, insert: 'USER-EDIT-' } })
    await waitFor(() =>
      expect(liveView(container)?.state.doc.toString()).toBe('USER-EDIT-disk-content'),
    )

    container.querySelector<HTMLElement>('[data-testid="theme-toggle"]')?.click()

    await waitFor(() => expect(document.documentElement.className).not.toBe(''))
    expect(liveView(container)?.state.doc.toString()).toBe('USER-EDIT-disk-content')
    expect(container.textContent).toContain('保存*')
  })

  it('切换主题后撤销历史与光标位置仍在', async () => {
    const { container } = renderEditor({ path: 'a.ts', initial: 'disk-content' })
    await waitFor(() => expect(liveView(container)).toBeTruthy())

    const view = liveView(container)
    view?.dispatch({ changes: { from: 0, insert: 'EDIT-' } })
    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('EDIT-disk-content'))
    const end = view?.state.doc.length ?? 0
    view?.dispatch({ selection: { anchor: end } })
    expect(view?.state.selection.main.head).toBe(end)

    container.querySelector<HTMLElement>('[data-testid="theme-toggle"]')?.click()
    await waitFor(() => expect(document.documentElement.className).not.toBe(''))

    expect(liveView(container)?.state.selection.main.head).toBe(end)
    undo(liveView(container) as EditorView)
    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('disk-content'))
  })

  it('切换文件（path 变化）仍以新文件内容重置编辑器与脏标记', async () => {
    const { container, rerender } = renderEditor({ path: 'a.ts', initial: 'AAA' })
    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('AAA'))
    liveView(container)?.dispatch({ changes: { from: 0, insert: 'edited-' } })
    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('edited-AAA'))

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    rerender(
      <QueryClientProvider client={qc}>
        <ThemeProvider>
          <CodeEditor path="b.ts" initial="BBB" />
        </ThemeProvider>
      </QueryClientProvider>,
    )

    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('BBB'))
    expect(container.textContent).not.toContain('保存*')
  })

  it('带未保存编辑切换文件（同一实例）→ 载入新文件内容且不误报外部变更', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tree = (path: string, initial: string) => (
      <QueryClientProvider client={qc}>
        <ThemeProvider>
          <CodeEditor path={path} initial={initial} />
        </ThemeProvider>
      </QueryClientProvider>
    )
    const { container, rerender } = render(tree('a.ts', 'AAA'))
    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('AAA'))
    liveView(container)?.dispatch({ changes: { from: 0, insert: 'edited-' } })
    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('edited-AAA'))

    rerender(tree('b.ts', 'BBB'))

    await waitFor(() => expect(liveView(container)?.state.doc.toString()).toBe('BBB'))
    expect(container.querySelector('[data-testid="external-change-banner"]')).toBeNull()
    expect(container.textContent).not.toContain('保存*')
  })

  it('跳转到首屏之外的行时滚动到该行（虚拟化下该行不在初始 DOM 中）', async () => {
    const doc = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join('\n')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThemeProvider>
          <CodeEditor path="big.ts" initial={doc} highlightRange={{ start: 1200, end: 1200 }} />
        </ThemeProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(liveView(container)).toBeTruthy())
    const host = container.querySelector('.cm-editor')?.parentElement as HTMLElement
    await waitFor(() => expect(host.scrollTop).toBeGreaterThan(1000))
  })

  it('跳转到文首附近的行时不产生大幅滚动', async () => {
    const doc = Array.from({ length: 5000 }, (_, i) => `line ${i + 1}`).join('\n')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThemeProvider>
          <CodeEditor path="big.ts" initial={doc} highlightRange={{ start: 2, end: 2 }} />
        </ThemeProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(liveView(container)).toBeTruthy())
    const host = container.querySelector('.cm-editor')?.parentElement as HTMLElement
    expect(host.scrollTop).toBeLessThan(1000)
  })
})

describe('CodeEditor 保存冲突检查——磁盘内容已变二进制', () => {
  it('read 抛 415/BINARY_FILE：中止保存、不发出写入、错误文案可见', async () => {
    vi.mocked(fileAPI.read).mockRejectedValue(
      apiError(415, 'BINARY_FILE', '这是二进制文件，不能以文本方式显示或编辑'),
    )
    vi.mocked(fileAPI.write).mockResolvedValue({ path: 'a.ts', written: true })
    const { container } = renderEditor({ path: 'a.ts', initial: 'AAA' })
    await waitFor(() => expect(liveView(container)).toBeTruthy())
    liveView(container)?.dispatch({ changes: { from: 0, insert: 'edited-' } })
    await waitFor(() => expect(container.textContent).toContain('保存*'))

    await userEvent.click(
      container.querySelector<HTMLElement>('[data-testid="save"]') as HTMLElement,
    )

    await waitFor(() =>
      expect(container.querySelector('[data-testid="write-error-banner"]')).not.toBeNull(),
    )
    expect(container.textContent).toContain('文件在磁盘上已是二进制内容')
    expect(fileAPI.write).not.toHaveBeenCalled()
  })

  it('其它读失败（文件不存在等）仍直接写入', async () => {
    vi.mocked(fileAPI.read).mockRejectedValue(apiError(404, 'FILE_NOT_FOUND', '文件不存在'))
    vi.mocked(fileAPI.write).mockResolvedValue({ path: 'a.ts', written: true })
    const { container } = renderEditor({ path: 'a.ts', initial: 'AAA' })
    await waitFor(() => expect(liveView(container)).toBeTruthy())
    liveView(container)?.dispatch({ changes: { from: 0, insert: 'edited-' } })
    await waitFor(() => expect(container.textContent).toContain('保存*'))

    await userEvent.click(
      container.querySelector<HTMLElement>('[data-testid="save"]') as HTMLElement,
    )

    await waitFor(() => expect(fileAPI.write).toHaveBeenCalledTimes(1))
    expect(fileAPI.write).toHaveBeenCalledWith('a.ts', 'edited-AAA', undefined)
    expect(container.querySelector('[data-testid="write-error-banner"]')).toBeNull()
    expect(container.textContent).toContain('已保存')
  })
})

describe('CodeEditor 保存请求在途', () => {
  it('在途期间的新输入不被标成已保存，且重复点击不再发出第二个 PUT', async () => {
    let resolveWrite: (() => void) | undefined
    vi.mocked(fileAPI.read).mockResolvedValue({ path: 'a.ts', content: 'AAA' })
    vi.mocked(fileAPI.write).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveWrite = () => resolve({ path: 'a.ts', written: true })
        }),
    )
    const { container } = renderEditor({ path: 'a.ts', initial: 'AAA' })
    await waitFor(() => expect(liveView(container)).toBeTruthy())

    liveView(container)?.dispatch({ changes: { from: 0, insert: 'first-' } })
    await waitFor(() => expect(container.textContent).toContain('保存*'))

    const saveBtn = () =>
      container.querySelector<HTMLElement>('[data-testid="save"]') as HTMLElement
    await userEvent.click(saveBtn())

    await waitFor(() => expect(fileAPI.write).toHaveBeenCalledTimes(1))
    liveView(container)?.dispatch({ changes: { from: 0, insert: 'second-' } })

    await userEvent.click(saveBtn())
    expect(fileAPI.write).toHaveBeenCalledTimes(1)

    resolveWrite?.()
    await waitFor(() => expect(saveBtn().textContent).not.toContain('保存中'))

    expect(liveView(container)?.state.doc.toString()).toBe('second-first-AAA')
    expect(container.textContent).toContain('保存*')
    expect(saveBtn().hasAttribute('disabled')).toBe(false)
  })
})
