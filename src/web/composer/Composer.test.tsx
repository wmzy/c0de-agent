import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '@/composer/Composer.js'
import { draftStorageKey, saveDraft } from '@/composer/draft.js'
import type { ImagePart, Prompt } from '@/composer/types.js'
import { FileSelectionContext } from '@/contexts/FileSelectionContext.js'
import { commandsAPI } from '@/services/commands.js'
import { fileAPI } from '@/services/file.js'
import { storageGet } from '@/utils/storage.js'

vi.mock('@/services/commands.js', () => ({
  commandsAPI: { list: vi.fn().mockResolvedValue({ commands: [] }) },
  commandsRootKey: () => ['commands'],
}))

vi.mock('@/services/workflows.js', () => {
  const workflowsAPI = { list: vi.fn().mockResolvedValue({ workflows: [] }) }
  return {
    workflowsAPI,
    workflowsQueryOptions: (projectId?: string) => ({
      queryKey: ['workflows', projectId],
      queryFn: () => workflowsAPI.list(projectId),
    }),
  }
})

vi.mock('@/services/file.js', () => ({
  fileAPI: { search: vi.fn().mockResolvedValue([]) },
}))

const predictPrompt = vi.fn()
vi.mock('@/services/assist.js', () => ({
  assistAPI: { predictPrompt: (...args: unknown[]) => predictPrompt(...(args as [])) },
}))

const execCommand = vi.fn(() => true)

beforeEach(() => {
  Object.defineProperty(document, 'execCommand', {
    value: execCommand,
    configurable: true,
    writable: true,
  })
  execCommand.mockClear()
})

afterEach(() => cleanup())

function renderComposer(props: Partial<ComponentProps<typeof Composer>> = {}) {
  const onSend = vi.fn()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={qc}>
      <FileSelectionContext.Provider
        value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
      >
        <Composer onSend={onSend} isStreaming={false} hasHistory={false} agents={[]} {...props} />
      </FileSelectionContext.Provider>
    </QueryClientProvider>,
  )
  return { onSend, qc, view, editor: screen.getByTestId('composer-editor') }
}

function pasteText(el: HTMLElement, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { items: [], getData: () => text },
  })
  fireEvent(el, event)
}

const LARGE = `${'x'.repeat(9000)}\r\nsecond`

describe('Composer 大段粘贴', () => {
  it('大段粘贴先要求确认，不直接插入', () => {
    const { editor } = renderComposer()
    pasteText(editor, LARGE)
    expect(execCommand).not.toHaveBeenCalled()
    const bar = screen.getByTestId('paste-confirm')
    expect(bar.textContent).toContain(`${LARGE.length} 字符`)
    expect(bar.textContent).toContain('2 行')
  })

  it('确认后插入规范化文本（CRLF → LF）并把焦点交还编辑器', () => {
    const { editor } = renderComposer()
    pasteText(editor, LARGE)
    fireEvent.click(screen.getByTestId('paste-confirm-insert'))
    expect(execCommand).toHaveBeenCalledWith('insertText', false, `${'x'.repeat(9000)}\nsecond`)
    expect(screen.queryByTestId('paste-confirm')).toBeNull()
    expect(document.activeElement).toBe(editor)
  })

  it('取消后丢弃该段文本且焦点交还编辑器', () => {
    const { editor } = renderComposer()
    pasteText(editor, LARGE)
    fireEvent.click(screen.getByTestId('paste-confirm-cancel'))
    expect(execCommand).not.toHaveBeenCalled()
    expect(screen.queryByTestId('paste-confirm')).toBeNull()
    expect(document.activeElement).toBe(editor)
  })

  it('短文本粘贴仍是即时插入，不弹确认条', () => {
    const { editor } = renderComposer()
    pasteText(editor, 'l1\nl2')
    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'l1\nl2')
    expect(screen.queryByTestId('paste-confirm')).toBeNull()
  })
})

describe('Composer 拖放文本入框', () => {
  function dropFiles(editor: HTMLElement, files: File[], text: string) {
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', {
      value: { files, getData: () => text },
    })
    fireEvent(editor.parentElement as HTMLElement, event)
  }

  it('拖放文本插入编辑器，焦点落在编辑器上（用户可继续直接打字）', () => {
    const { editor } = renderComposer()
    const elsewhere = document.createElement('button')
    document.body.appendChild(elsewhere)
    elsewhere.focus()

    dropFiles(editor, [], 'dropped line')

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'dropped line')
    expect(document.activeElement).toBe(editor)
    elsewhere.remove()
  })

  it('拖放同样归一换行，并对大段内容弹确认条而非直接灌入', () => {
    const { editor } = renderComposer()
    dropFiles(editor, [], LARGE)

    expect(execCommand).not.toHaveBeenCalled()
    const bar = screen.getByTestId('paste-confirm')
    expect(bar.textContent).toContain(`${LARGE.length} 字符`)
    fireEvent.click(screen.getByTestId('paste-confirm-insert'))
    expect(execCommand).toHaveBeenCalledWith('insertText', false, `${'x'.repeat(9000)}\nsecond`)
  })

  it('同批既有图片又有文本时两者都处理，文本不被丢弃', async () => {
    const { editor } = renderComposer()
    const png = new File(['x'], 'a.png', { type: 'image/png' })
    dropFiles(editor, [png], 'kept text')

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'kept text')
    await waitFor(() => expect(screen.getByTestId('attachment-bar').textContent).toContain('1 张'))
  })
})

describe('Composer 图文混排粘贴', () => {
  function pasteMixed(el: HTMLElement, items: unknown[], text: string) {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { items, getData: () => text },
    })
    fireEvent(el, event)
  }

  it('同批既有图片又有文本时两者都处理，文本不被丢弃', async () => {
    const { editor } = renderComposer()
    const png = new File(['x'], 'a.png', { type: 'image/png' })
    pasteMixed(editor, [{ type: 'image/png', getAsFile: () => png }], 'kept text')

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'kept text')
    await waitFor(() => expect(screen.getByTestId('attachment-bar').textContent).toContain('1 张'))
  })

  it('同批两张图片全部收下，文本照旧插入', async () => {
    const { editor } = renderComposer()
    const a = new File(['a'], 'a.png', { type: 'image/png' })
    const b = new File(['b'], 'b.png', { type: 'image/png' })
    pasteMixed(
      editor,
      [
        { type: 'image/png', getAsFile: () => a },
        { type: 'image/png', getAsFile: () => b },
      ],
      'kept text',
    )

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'kept text')
    await waitFor(() => expect(screen.getByTestId('attachment-bar').textContent).toContain('2 张'))
  })

  it('纯图片粘贴（无文本）仍是只加附件，不往输入框插空文本', async () => {
    const { editor } = renderComposer()
    const png = new File(['x'], 'a.png', { type: 'image/png' })
    pasteMixed(editor, [{ type: 'image/png', getAsFile: () => png }], '')

    expect(execCommand).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('attachment-bar').textContent).toContain('1 张'))
  })
})

describe('Composer 跨实例还原草稿', () => {
  const failedDraft: { prompt: Prompt; images: ImagePart[] } = {
    prompt: [{ type: 'text', content: '失败的那条', start: 0, end: 5 }],
    images: [],
  }

  function Harness() {
    return (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FileSelectionContext.Provider
          value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
        >
          <Composer
            onSend={vi.fn()}
            isStreaming={false}
            hasHistory={false}
            agents={[]}
            restoreDraft={{ ...failedDraft }}
          />
        </FileSelectionContext.Provider>
      </QueryClientProvider>
    )
  }

  it('载荷内容不变时只还原一次，父组件后续重渲染不再覆盖用户编辑', () => {
    const view = render(<Harness />)
    const editor = screen.getByTestId('composer-editor')
    fireEvent.input(editor, { target: { textContent: '失败的那条' } })
    expect(editor.textContent).toContain('失败的那条')

    fireEvent.input(editor, { target: { textContent: '失败的那条 我改的' } })

    view.rerender(<Harness />)

    expect(editor.textContent).toContain('我改的')
  })
})

describe('Composer 草稿持久化', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('未发送的内容在重新挂载（切会话/刷新）后按作用域回填', () => {
    const { view } = renderComposer({ draftScope: 's:one' })
    fireEvent.input(screen.getByTestId('composer-editor'), {
      target: { textContent: '未发送的草稿' },
    })
    expect(storageGet(draftStorageKey('s:one'))).toContain('未发送的草稿')

    view.unmount()
    renderComposer({ draftScope: 's:one' })
    expect(screen.getByTestId('composer-editor').textContent).toContain('未发送的草稿')
  })

  it('不同作用域之间不串草稿：另一会话不显示上一会话未发送的内容', () => {
    const { view } = renderComposer({ draftScope: 's:one' })
    fireEvent.input(screen.getByTestId('composer-editor'), {
      target: { textContent: '属于 one 的草稿' },
    })
    view.unmount()

    renderComposer({ draftScope: 's:two' })
    expect(screen.getByTestId('composer-editor').textContent).not.toContain('属于 one 的草稿')
  })

  it('发送成功后清除该作用域的草稿（回填不得复活已发出的消息）', () => {
    const { view } = renderComposer({ draftScope: 's:one' })
    const editor = screen.getByTestId('composer-editor')
    fireEvent.input(editor, { target: { textContent: '这条要发出去' } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(storageGet(draftStorageKey('s:one'))).toBeNull()

    view.unmount()
    renderComposer({ draftScope: 's:one' })
    expect(screen.getByTestId('composer-editor').textContent).not.toContain('这条要发出去')
  })

  function pasteImage(el: HTMLElement, file: File) {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { items: [{ type: file.type, getAsFile: () => file }], getData: () => '' },
    })
    fireEvent(el, event)
  }

  it('图片附件随草稿一起回填', async () => {
    const { view } = renderComposer({ draftScope: 's:img' })
    pasteImage(
      screen.getByTestId('composer-editor'),
      new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }),
    )
    await waitFor(() => expect(screen.getByTestId('attachment-bar')).toBeTruthy())

    view.unmount()
    renderComposer({ draftScope: 's:img' })
    await waitFor(() => expect(screen.getByTestId('attachment-bar')).toBeTruthy())
  })

  it('图片超出持久化预算时只存文本——大量附件不得把文本草稿一起挤掉', async () => {
    const { view } = renderComposer({ draftScope: 's:big' })
    const editor = screen.getByTestId('composer-editor')
    fireEvent.input(editor, { target: { textContent: '文本要留住' } })
    pasteImage(editor, new File([new Uint8Array(800_000)], 'big.png', { type: 'image/png' }))
    await waitFor(() => expect(screen.getByTestId('attachment-bar')).toBeTruthy())

    view.unmount()
    renderComposer({ draftScope: 's:big' })
    expect(screen.getByTestId('composer-editor').textContent).toContain('文本要留住')
    expect(screen.queryByTestId('attachment-bar')).toBeNull()
  })
})

describe('Composer @ 提及浮层的键盘索引与渲染列表同源', () => {
  const files = Array.from({ length: 30 }, (_, i) => ({ path: `src/f${i}.ts`, type: 'file' }))

  async function openAtMenu() {
    vi.mocked(fileAPI.search).mockResolvedValue(files as never)
    const { editor } = renderComposer({ projectId: 'p1' })
    editor.textContent = '@q'
    const text = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 2)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)
    await waitFor(() => expect(screen.getByTestId('at-menu')).toBeTruthy())
    return editor
  }

  it('↓ 走到列表末项后仍有高亮，Enter 插入的是被渲染出来的那一项', async () => {
    const editor = await openAtMenu()
    const menu = screen.getByTestId('at-menu')
    expect(menu.querySelectorAll('[role="option"]')).toHaveLength(20)
    const rendered = Array.from(menu.querySelectorAll('[role="option"]')).map((n) => n.textContent)

    for (let i = 0; i < 25; i++) {
      fireEvent.keyDown(editor, { key: 'ArrowDown' })
    }
    const selected = menu.querySelectorAll('[aria-selected="true"]')
    expect(selected).toHaveLength(1)
    const highlighted = selected[0]?.textContent ?? ''

    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(editor.textContent).toContain(highlighted as string)
    expect(rendered).toContain(highlighted as string)
    expect(editor.textContent).not.toContain('src/f20.ts')
  })

  it('高亮项随 ↓ 在已渲染的候选间移动（高亮空间 = 渲染列表）', async () => {
    const editor = await openAtMenu()
    const menu = screen.getByTestId('at-menu')
    expect(menu.querySelector('[aria-selected="true"]')?.textContent).toBe('src/f0.ts')

    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    fireEvent.keyDown(editor, { key: 'ArrowDown' })
    expect(menu.querySelector('[aria-selected="true"]')?.textContent).toBe('src/f2.ts')

    fireEvent.keyDown(editor, { key: 'ArrowUp' })
    expect(menu.querySelector('[aria-selected="true"]')?.textContent).toBe('src/f1.ts')
  })
})

describe('Composer @ 浮层在文件搜索在途时的加载态', () => {
  function renderWithSearch(search: () => Promise<never>) {
    vi.mocked(fileAPI.search).mockImplementation(search)
    return renderComposer({ projectId: 'p1' })
  }

  it('搜索在途时浮层显示「搜索中」而不是消失', async () => {
    const { editor } = renderWithSearch(() => new Promise(() => {}))
    editor.textContent = '@q'
    const text = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 2)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)

    await waitFor(() => expect(screen.getByTestId('at-menu-loading')).toBeTruthy())
    expect(screen.getByTestId('at-menu-loading').textContent).toContain('搜索中')
  })

  it('搜索在途时 Enter 不会被浮层吞掉（消息照常发出）', async () => {
    const { editor, onSend } = renderWithSearch(() => new Promise(() => {}))
    editor.textContent = '@q'
    const text = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 2)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)
    await waitFor(() => expect(screen.getByTestId('at-menu-loading')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalled())
  })
})

describe('Composer @ 补全的目录下钻与在途收窄', () => {
  function typeToken(editor: HTMLElement, text: string) {
    editor.textContent = text
    const node = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(node, text.length)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)
  }

  function renderWithSearch(search: (q: string) => Promise<unknown>) {
    vi.mocked(fileAPI.search).mockImplementation(search as never)
    const { editor } = renderComposer({ projectId: 'p1' })
    return editor
  }

  it('Enter 接受目录候选：@token 变 @src/，浮层续开并列出该目录子项', async () => {
    const editor = renderWithSearch(async (q) => {
      if (q === 'sr') {
        return [
          { path: 'src', type: 'directory' },
          { path: 'src/a.ts', type: 'file' },
        ]
      }
      if (q === 'src/') {
        return [
          { path: 'src/b.ts', type: 'file' },
          { path: 'src/c', type: 'directory' },
        ]
      }
      return []
    })
    typeToken(editor, '@sr')
    await waitFor(() => expect(screen.getByTestId('at-menu')).toBeTruthy())
    expect(screen.getByTestId('at-menu').querySelector('[aria-selected="true"]')?.textContent).toBe(
      'src/',
    )

    fireEvent.keyDown(editor, { key: 'Enter' })
    await waitFor(() => expect(editor.textContent).toBe('@src/'))
    expect(screen.getByTestId('at-menu')).toBeTruthy()
    await waitFor(() => {
      const rows = Array.from(screen.getByTestId('at-menu').querySelectorAll('[role="option"]'))
      expect(rows.map((n) => n.textContent)).toEqual(['src/c/', 'src/b.ts'])
    })
  })

  it('搜索在途时旧结果按新 query 子序列收窄，浮层不闪「搜索中」', async () => {
    const editor = renderWithSearch((q) => {
      if (q === 's') {
        return Promise.resolve([
          { path: 'src/app.ts', type: 'file' },
          { path: 'src/store.ts', type: 'file' },
          { path: 'docs/readme.md', type: 'file' },
        ])
      }
      return new Promise(() => {})
    })
    typeToken(editor, '@s')
    await waitFor(() =>
      expect(
        Array.from(screen.getByTestId('at-menu').querySelectorAll('[role="option"]')).map(
          (n) => n.textContent,
        ),
      ).toEqual(['src/store.ts', 'src/app.ts', 'docs/readme.md']),
    )

    typeToken(editor, '@st')
    await waitFor(() =>
      expect(
        Array.from(screen.getByTestId('at-menu').querySelectorAll('[role="option"]')).map(
          (n) => n.textContent,
        ),
      ).toEqual(['src/store.ts', 'src/app.ts']),
    )
    expect(screen.queryByTestId('at-menu-loading')).toBeNull()
  })
})

describe('Composer 浮层候选源读取失败时的错误态', () => {
  function typeToken(editor: HTMLElement, text: string) {
    editor.textContent = text
    const node = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(node, text.length)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)
  }

  function renderFailed() {
    return renderComposer({ projectId: 'p1' })
  }

  afterEach(() => {
    vi.mocked(fileAPI.search).mockResolvedValue([] as never)
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: [] } as never)
  })

  it('文件搜索失败时浮层显示原因，而不是渲染成「没有匹配」', async () => {
    vi.mocked(fileAPI.search).mockRejectedValue(new Error('搜索服务炸了'))
    const { editor } = renderFailed()
    typeToken(editor, '@rea')

    await waitFor(() => expect(screen.getByTestId('at-menu-error')).toBeTruthy())
    expect(screen.getByTestId('at-menu-error').textContent).toContain('搜索服务炸了')
    expect(screen.queryByTestId('at-menu')).toBeNull()
    expect(screen.queryByTestId('at-menu-loading')).toBeNull()
  })

  it('失败态下 Enter 仍把消息发出去（不被浮层吞掉）', async () => {
    vi.mocked(fileAPI.search).mockRejectedValue(new Error('boom'))
    const { editor, onSend } = renderFailed()
    typeToken(editor, '@rea')
    await waitFor(() => expect(screen.getByTestId('at-menu-error')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Enter' })
    await waitFor(() => expect(onSend).toHaveBeenCalled())
  })

  it('点失败行的「重试」后候选恢复（用户不必重打一遍）', async () => {
    vi.mocked(fileAPI.search)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue([{ path: 'src/a.ts', type: 'file' }] as never)
    const { editor } = renderFailed()
    typeToken(editor, '@a')
    await waitFor(() => expect(screen.getByTestId('at-menu-error')).toBeTruthy())

    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.getByTestId('at-menu')).toBeTruthy())
  })

  it('斜杠命令列表读取失败时同样给出原因与重试', async () => {
    vi.mocked(commandsAPI.list).mockRejectedValue(new Error('命令服务不可用'))
    const { editor } = renderFailed()
    typeToken(editor, '/')

    await waitFor(() => expect(screen.getByTestId('slash-menu-error')).toBeTruthy())
    expect(screen.getByTestId('slash-menu-error').textContent).toContain('命令服务不可用')
  })
})

describe('Composer 工具权限确认 dock 的到达/拒绝可达性', () => {
  function renderWithPermission(onPermissionCancel: () => void, onPermissionConfirm = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = (permission: { tool: string; input: unknown } | null) => (
      <QueryClientProvider client={qc}>
        <FileSelectionContext.Provider
          value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
        >
          <Composer
            onSend={vi.fn()}
            isStreaming
            hasHistory
            agents={[]}
            permission={permission}
            permissionAllowAlways
            onPermissionConfirm={onPermissionConfirm}
            onPermissionCancel={onPermissionCancel}
          />
        </FileSelectionContext.Provider>
      </QueryClientProvider>
    )
    const { rerender } = render(view(null))
    return {
      editor: screen.getByTestId('composer-editor'),
      onPermissionConfirm,
      requestPermission: () => rerender(view({ tool: 'bash', input: { command: 'rm -rf /' } })),
      dock: () => screen.getByTestId('permission-dock'),
    }
  }

  it('挂载即成为 alertdialog 并接管焦点（读屏播报标题与入参）', async () => {
    const { editor, requestPermission, dock } = renderWithPermission(vi.fn())
    editor.focus()
    requestPermission()
    await waitFor(() => expect(document.activeElement).toBe(dock()))
    expect(dock().getAttribute('role')).toBe('alertdialog')
    const labelId = dock().getAttribute('aria-labelledby') as string
    expect(document.getElementById(labelId)?.textContent).toContain('bash')
    expect(
      document.getElementById(dock().getAttribute('aria-describedby') as string)?.textContent,
    ).toContain('rm -rf /')
  })

  it('Esc 拒绝该次请求（键盘用户不必瞄准按钮）', async () => {
    const onCancel = vi.fn()
    const { editor, requestPermission, dock } = renderWithPermission(onCancel)
    editor.focus()
    requestPermission()
    await waitFor(() => expect(document.activeElement).toBe(dock()))
    fireEvent.keyDown(dock(), { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('允许按钮仍走确认回调，不被 Esc 语义吞掉', async () => {
    const onConfirm = vi.fn()
    const { editor, requestPermission, dock } = renderWithPermission(vi.fn(), onConfirm)
    editor.focus()
    requestPermission()
    await waitFor(() => expect(document.activeElement).toBe(dock()))
    fireEvent.click(screen.getByText('允许'))
    expect(onConfirm).toHaveBeenCalledWith(false)
  })

  it('propose_plan 展示计划审批卡片：显示计划正文与批准/拒绝计划按钮，不提供始终允许', async () => {
    const onConfirm = vi.fn()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <FileSelectionContext.Provider
          value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
        >
          <Composer
            onSend={vi.fn()}
            isStreaming
            hasHistory
            agents={[]}
            permission={{
              tool: 'propose_plan',
              input: { plan: '1. 修改 src/a.ts\n2. 运行测试' },
            }}
            permissionAllowAlways
            onPermissionConfirm={onConfirm}
            onPermissionCancel={vi.fn()}
          />
        </FileSelectionContext.Provider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('permission-dock')).toBeTruthy())
    const dock = screen.getByTestId('permission-dock')
    expect(dock.textContent).toContain('计划待批准')
    expect(dock.textContent).toContain('1. 修改 src/a.ts')
    expect(dock.textContent).not.toContain('本会话始终允许该工具')
    fireEvent.click(screen.getByText('批准计划'))
    expect(onConfirm).toHaveBeenCalledWith(false)
  })
})

describe('Composer 浮层候选插不进去时不再吞掉 Enter', () => {
  function renderForAtMenu() {
    vi.mocked(fileAPI.search).mockResolvedValue([{ path: 'src/f0.ts', type: 'file' }] as never)
    return renderComposer({ projectId: 'p1' })
  }

  function typeAtQuery(editor: HTMLElement) {
    editor.textContent = '@q'
    const text = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 2)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)
  }

  function moveCursorToStart(editor: HTMLElement) {
    const text = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(text, 0)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
  }

  it('光标离开 @token 后按 Enter：浮层关闭，消息照常发出（不再是静默无反应）', async () => {
    const { editor, onSend } = renderForAtMenu()
    typeAtQuery(editor)
    await waitFor(() => expect(screen.getByTestId('at-menu')).toBeTruthy())

    moveCursorToStart(editor)
    fireEvent.keyDown(editor, { key: 'Enter' })

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('at-menu')).toBeNull()
    expect(onSend.mock.calls[0]?.[0].text).toContain('@q')
  })

  it('光标仍在 @token 上时 Enter 仍然插入候选（正常路径不受影响）', async () => {
    const { editor, onSend } = renderForAtMenu()
    typeAtQuery(editor)
    await waitFor(() => expect(screen.getByTestId('at-menu')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Enter' })
    await waitFor(() => expect(editor.textContent).toContain('src/f0.ts'))
    expect(onSend).not.toHaveBeenCalled()
  })
})

describe('Composer Tab 关浮层后不会被重新检测弹回来', () => {
  function typeText(editor: HTMLElement, text: string) {
    editor.textContent = text
    const node = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(node, text.length)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)
  }

  function renderWithSubcommand() {
    vi.mocked(commandsAPI.list).mockResolvedValue({
      commands: [
        {
          name: 'git',
          description: 'git 子命令',
          subcommands: [
            { name: 'status', description: '查看状态' },
            { name: 'commit', description: '提交' },
          ],
        },
      ],
    } as never)
    return renderComposer().editor
  }

  it('Tab 关掉子命令浮层后它不再自己弹回来', async () => {
    const editor = renderWithSubcommand()
    typeText(editor, '/git ')
    await waitFor(() => expect(screen.getByTestId('subcommand-menu')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Tab' })

    await waitFor(() => expect(screen.queryByTestId('subcommand-menu')).toBeNull())
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByTestId('subcommand-menu')).toBeNull()
  })

  it('Esc 与 Tab 关掉的是同一个浮层（两条路径都不弹回）', async () => {
    const editor = renderWithSubcommand()
    typeText(editor, '/git ')
    await waitFor(() => expect(screen.getByTestId('subcommand-menu')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.queryByTestId('subcommand-menu')).toBeNull()

    typeText(editor, '/git s')
    await waitFor(() => expect(screen.getByTestId('subcommand-menu')).toBeTruthy())
  })
})

describe('Composer 未定的交互状态不跨作用域', () => {
  function ScopeHarness({
    scope,
    onSend,
    onSteer,
  }: {
    scope: string
    onSend: () => boolean | undefined | Promise<boolean | undefined>
    onSteer?: (message: string) => boolean | undefined | Promise<boolean | undefined>
  }) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return (
      <QueryClientProvider client={qc}>
        <FileSelectionContext.Provider
          value={{ selectedFile: null, openFile: () => {}, closeFile: () => {} }}
        >
          <Composer
            onSend={onSend}
            onSteer={onSteer}
            isStreaming={onSteer !== undefined}
            hasHistory={false}
            agents={[]}
            draftScope={scope}
          />
        </FileSelectionContext.Provider>
      </QueryClientProvider>
    )
  }

  afterEach(() => {
    localStorage.clear()
  })

  it('A 的发送失败不回填进切过去之后的 B，而是落回 A 自己的草稿', async () => {
    let settle: ((ok: boolean) => void) | undefined
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          settle = resolve
        }),
    )
    const view = render(<ScopeHarness scope="s:one" onSend={onSend} />)
    const editor = screen.getByTestId('composer-editor')
    fireEvent.input(editor, { target: { textContent: '属于 A 的正文' } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(editor.textContent).not.toContain('属于 A 的正文')

    view.rerender(<ScopeHarness scope="s:two" onSend={onSend} />)
    settle?.(false)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(editor.textContent).not.toContain('属于 A 的正文')
    expect(storageGet(draftStorageKey('s:two'))).toBeNull()
    expect(storageGet(draftStorageKey('s:one'))).toContain('属于 A 的正文')
    view.rerender(<ScopeHarness scope="s:one" onSend={onSend} />)
    expect(editor.textContent).toContain('属于 A 的正文')
  })

  it('未切作用域时失败仍原样还回输入（守卫不得误伤这条既有承诺）', async () => {
    let settle: ((ok: boolean) => void) | undefined
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          settle = resolve
        }),
    )
    render(<ScopeHarness scope="s:one" onSend={onSend} />)
    const editor = screen.getByTestId('composer-editor')
    fireEvent.input(editor, { target: { textContent: '失败要还回来' } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    settle?.(false)

    await waitFor(() => expect(editor.textContent).toContain('失败要还回来'))
    expect(storageGet(draftStorageKey('s:one'))).toContain('失败要还回来')
  })

  it('A 的大段粘贴确认条不跟到 B', () => {
    const view = render(<ScopeHarness scope="s:one" onSend={vi.fn()} />)
    const editor = screen.getByTestId('composer-editor')
    pasteText(editor, LARGE)
    expect(screen.getByTestId('paste-confirm')).toBeTruthy()

    view.rerender(<ScopeHarness scope="s:two" onSend={vi.fn()} />)

    expect(screen.queryByTestId('paste-confirm')).toBeNull()
  })

  it('A 的追加指令落地时不清掉 B 的草稿（同文也不行）', async () => {
    let settle: ((ok: boolean) => void) | undefined
    const onSteer = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          settle = resolve
        }),
    )
    saveDraft('s:two', [{ type: 'text', content: '同一段指令', start: 0, end: 5 }], [])

    const view = render(<ScopeHarness scope="s:one" onSend={vi.fn()} onSteer={onSteer} />)
    const editor = screen.getByTestId('composer-editor')
    fireEvent.input(editor, { target: { textContent: '同一段指令' } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(onSteer).toHaveBeenCalledTimes(1)

    view.rerender(<ScopeHarness scope="s:two" onSend={vi.fn()} onSteer={onSteer} />)
    expect(editor.textContent).toContain('同一段指令')

    settle?.(true)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(editor.textContent).toContain('同一段指令')
    expect(storageGet(draftStorageKey('s:two'))).toContain('同一段指令')
  })
})

describe('Composer 浮层打开时 Shift+Enter 不确认候选', () => {
  function typeToken(editor: HTMLElement, text: string) {
    editor.textContent = text
    const node = editor.firstChild as Text
    const range = document.createRange()
    range.setStart(node, text.length)
    range.collapse(true)
    const sel = window.getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(range)
    fireEvent.input(editor)
  }

  function renderPopover() {
    vi.mocked(fileAPI.search).mockResolvedValue([{ path: 'src/f0.ts', type: 'file' }] as never)
    vi.mocked(commandsAPI.list).mockResolvedValue({
      commands: [
        { name: 'help', description: '帮助' },
        { name: 'hello', description: '打招呼' },
      ],
    } as never)
    return renderComposer({ projectId: 'p1' })
  }

  afterEach(() => {
    vi.mocked(fileAPI.search).mockResolvedValue([] as never)
    vi.mocked(commandsAPI.list).mockResolvedValue({ commands: [] } as never)
  })

  it('@ 浮层开着时 Shift+Enter 不改写已打的字、也不发送', async () => {
    const { editor, onSend } = renderPopover()
    typeToken(editor, '@src')
    await waitFor(() => expect(screen.getByTestId('at-menu')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true })

    expect(editor.textContent).toBe('@src')
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByTestId('at-menu')).toBeTruthy()
  })

  it('斜杠浮层开着时 Shift+Enter 不把 /hel 改写成 /help ', async () => {
    const { editor, onSend } = renderPopover()
    typeToken(editor, '/hel')
    await waitFor(() => expect(screen.getByTestId('slash-menu')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true })

    expect(editor.textContent).toBe('/hel')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('同一浮层里裸 Enter 仍然确认候选（Shift 只是不放行发送，不影响确认）', async () => {
    const { editor, onSend } = renderPopover()
    typeToken(editor, '@src')
    await waitFor(() => expect(screen.getByTestId('at-menu')).toBeTruthy())

    fireEvent.keyDown(editor, { key: 'Enter' })

    await waitFor(() => expect(editor.textContent).toContain('src/f0.ts'))
    expect(onSend).not.toHaveBeenCalled()
  })
})

describe('Composer 空输入预测 ghost', () => {
  function renderPredicting(opts?: { enabled?: boolean; hasHistory?: boolean }) {
    const { editor } = renderComposer({
      hasHistory: opts?.hasHistory ?? true,
      predictNext: opts?.enabled === false ? undefined : { sessionId: 's1', enabled: true },
    })
    return editor
  }

  async function settlePrediction() {
    await act(async () => {
      vi.advanceTimersByTime(900)
      await Promise.resolve()
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    predictPrompt.mockReset()
  })

  it('空闲后 ghost 渲染在占位符位置；→ 采纳为输入正文；再按 → 不残留', async () => {
    predictPrompt.mockResolvedValue({ prediction: '继续跑测试' })
    const editor = renderPredicting()
    await settlePrediction()
    const ghost = screen.getByTestId('composer-ghost')
    expect(ghost.textContent).toBe('继续跑测试')

    fireEvent.keyDown(editor, { key: 'ArrowRight' })
    expect(editor.textContent).toBe('继续跑测试')
    expect(screen.queryByTestId('composer-ghost')).toBeNull()
  })

  it('Esc 忽略本次预测：ghost 消失且不再回填', async () => {
    predictPrompt.mockResolvedValue({ prediction: '继续跑测试' })
    const editor = renderPredicting()
    await settlePrediction()
    expect(screen.getByTestId('composer-ghost')).toBeTruthy()

    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.queryByTestId('composer-ghost')).toBeNull()
    expect(editor.textContent).not.toContain('继续跑测试')
  })

  it('未开启（predictNext 缺省）不发起请求', async () => {
    renderPredicting({ enabled: false })
    await settlePrediction()
    expect(predictPrompt).not.toHaveBeenCalled()
  })

  it('空会话（hasHistory=false）不预测：没有可跟进的上下文', async () => {
    renderPredicting({ hasHistory: false })
    await settlePrediction()
    expect(predictPrompt).not.toHaveBeenCalled()
  })

  it('prediction=null（模型无把握）不渲染 ghost', async () => {
    predictPrompt.mockResolvedValue({ prediction: null })
    renderPredicting()
    await settlePrediction()
    expect(screen.queryByTestId('composer-ghost')).toBeNull()
  })
})
