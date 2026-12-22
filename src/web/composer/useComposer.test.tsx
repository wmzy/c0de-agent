import { act, renderHook, waitFor } from '@testing-library/react'
import {
  createElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  StrictMode,
} from 'react'
import { describe, expect, it, vi } from 'vitest'
import { loadDraft } from '@/composer/draft.js'
import { loadHistory, saveHistory } from '@/composer/history.js'
import { type PopoverState, useComposer } from '@/composer/useComposer.js'
import type { CommandInfo } from '@/hooks/useCommands.js'

function strictWrapper({ children }: { children: ReactNode }) {
  return createElement(StrictMode, null, children)
}

function renderComposer() {
  return renderHook(
    () =>
      useComposer({
        onSend: vi.fn(),
        onAbort: vi.fn(),
        onSteer: vi.fn(),
        isStreaming: false,
        hasHistory: false,
        commands: [],
      }),
    { wrapper: strictWrapper },
  )
}

function imageFile(name = 'a.png'): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' })
}

async function flushImageRead(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

describe('useComposer 图片添加', () => {
  it('StrictMode 下添加一张图片只产生一个附件（更新器副作用不重复执行）', async () => {
    const { result } = renderComposer()
    act(() => {
      result.current.addImage(imageFile())
    })
    await waitFor(() => {
      expect(result.current.images.length).toBeGreaterThan(0)
    })
    await flushImageRead()
    expect(result.current.images).toHaveLength(1)
    expect(result.current.images[0]?.mediaType).toBe('image/png')
  })

  it('连续添加两张图片累计为两个附件', async () => {
    const { result } = renderComposer()
    act(() => {
      result.current.addImage(imageFile('a.png'))
    })
    await flushImageRead()
    act(() => {
      result.current.addImage(imageFile('b.png'))
    })
    await flushImageRead()
    expect(result.current.images).toHaveLength(2)
  })

  it('超过数量上限的图片被拒绝且给出提示', async () => {
    const { result } = renderComposer()
    for (let i = 0; i < 6; i++) {
      act(() => {
        result.current.addImage(imageFile(`a${i}.png`))
      })
      await flushImageRead()
    }
    expect(result.current.images).toHaveLength(6)
    act(() => {
      result.current.addImage(imageFile('overflow.png'))
    })
    await flushImageRead()
    expect(result.current.images).toHaveLength(6)
    expect(result.current.imageError).toContain('最多添加')
  })

  it('一次批量添加（拖放/粘贴多张）同样受 6 张上限约束', async () => {
    const { result } = renderComposer()
    act(() => {
      for (let i = 0; i < 9; i++) {
        result.current.addImage(imageFile(`batch${i}.png`))
      }
    })
    await flushImageRead()
    expect(result.current.images).toHaveLength(6)
    expect(result.current.imageError).toContain('最多添加')
  })
})

import type { ImagePart } from '@/composer/types.js'
import { promptToText } from '@/composer/types.js'

type PillInsertResult = {
  promptRef: { current: { map: (fn: (p: { type: string }) => unknown) => unknown[] } }
  insertFile: (path: string) => void
  appendFileReference: (path: string) => void
  appendSnippetReference: (
    path: string,
    lineStart: number,
    lineEnd: number,
    snippet: string,
  ) => void
  appendTerminalReference: (label: string, content: string) => void
  handleInput: () => void
  handleKeyDown: (e: ReactKeyboardEvent) => void
  insertAtDirectory: (path: string) => boolean
  popoverQuery: () => string
  pressKey: (e: ReactKeyboardEvent) => void
  send: () => void
  onSend: ReturnType<typeof vi.fn>
  setCursorEnd: () => void
  editor: HTMLDivElement
  popover: () => PopoverState
}

function renderComposerWithEditor(draftScope?: string, commands?: CommandInfo[]): PillInsertResult {
  const editor = document.createElement('div')
  editor.setAttribute('contenteditable', 'true')
  document.body.appendChild(editor)
  const onSend = vi.fn()
  const { result } = renderHook(
    () =>
      useComposer({
        onSend,
        onAbort: vi.fn(),
        onSteer: vi.fn(),
        isStreaming: false,
        hasHistory: false,
        commands: commands ?? [],
        draftScope,
      }),
    { wrapper: strictWrapper },
  )
  act(() => {
    result.current.editorRef.current = editor
  })
  const setCursorEnd = () => {
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }
  return {
    promptRef: result.current.promptRef as PillInsertResult['promptRef'],
    insertFile: result.current.insertFile,
    appendFileReference: result.current.appendFileReference,
    appendSnippetReference: result.current.appendSnippetReference,
    appendTerminalReference: result.current.appendTerminalReference,
    handleInput: result.current.handleInput,
    handleKeyDown: result.current.handleKeyDown,
    insertAtDirectory: result.current.insertAtDirectory,
    popoverQuery: () => result.current.popoverQuery,
    pressKey: (e) => result.current.handleKeyDown(e),
    send: result.current.send,
    onSend,
    setCursorEnd,
    editor,
    popover: () => result.current.popover,
  }
}

function typeText(c: PillInsertResult, text: string): void {
  act(() => {
    c.editor.appendChild(document.createTextNode(text))
    c.setCursorEnd()
    c.handleInput()
  })
}

const pillTypes = (c: PillInsertResult): string[] =>
  (c.promptRef.current.map((p: { type: string }) => p.type) as string[]).filter((t) => t !== 'text')

describe('useComposer 目录链式下钻', () => {
  it('insertAtDirectory 把 @token 换成 @path/ 文本，浮层续开且 query 下钻一级', () => {
    const c = renderComposerWithEditor()
    act(() => {
      c.appendFileReference('src/a.ts')
    })
    typeText(c, '@sr')
    let ok = false
    act(() => {
      ok = c.insertAtDirectory('src')
    })
    expect(ok).toBe(true)
    expect(promptToText(c.promptRef.current as never)).toBe('src/a.ts @src/')
    expect(c.popover()).toBe('at')
    expect(c.popoverQuery()).toBe('src/')
    expect(pillTypes(c)).toEqual(['file'])
  })

  it('光标不在 @token 上时替换失败（返回 false，调用方走浮层失活兜底）', () => {
    const c = renderComposerWithEditor()
    typeText(c, '@sr')
    const range = document.createRange()
    range.setStart(c.editor.firstChild as Node, 0)
    range.collapse(true)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    let ok = true
    act(() => {
      ok = c.insertAtDirectory('src')
    })
    expect(ok).toBe(false)
    expect(promptToText(c.promptRef.current as never)).toBe('@sr')
  })
})

describe('useComposer pill 保留', () => {
  it('insertFile（@ popover）保留既有 file/snippet/terminal pill', () => {
    const c = renderComposerWithEditor()
    act(() => {
      c.appendFileReference('src/a.ts')
      c.appendSnippetReference('src/b.ts', 1, 3, 'snippet-b')
      c.appendTerminalReference('🖥 cmd', 'out')
    })
    expect(pillTypes(c)).toEqual(['file', 'snippet', 'terminal'])
    typeText(c, '@b')
    act(() => {
      c.insertFile('src/c.ts')
    })
    expect(pillTypes(c)).toEqual(['file', 'snippet', 'terminal', 'file'])
    expect(promptToText(c.promptRef.current as never)).toContain('src/a.ts')
    expect(promptToText(c.promptRef.current as never)).toContain('src/c.ts')
  })

  it('appendFileReference 保留既有 snippet/terminal pill', () => {
    const c = renderComposerWithEditor()
    act(() => {
      c.appendSnippetReference('src/b.ts', 1, 3, 'snippet-b')
      c.appendTerminalReference('🖥 cmd', 'out')
      c.appendFileReference('src/a.ts')
    })
    expect(pillTypes(c)).toEqual(['snippet', 'terminal', 'file'])
  })

  it('send 的 files 包含全部 file pill（未被降级为文本）', () => {
    const c = renderComposerWithEditor()
    act(() => {
      c.appendFileReference('src/a.ts')
    })
    typeText(c, '@b')
    act(() => {
      c.insertFile('src/c.ts')
    })
    act(() => {
      c.send()
    })
    expect(c.onSend).toHaveBeenCalledTimes(1)
    const payload = c.onSend.mock.calls[0]?.[0] as { files: string[]; images: ImagePart[] }
    expect(payload.files).toEqual(['src/a.ts', 'src/c.ts'])
  })

  it('↑ 回溯不把历史条目写成本会话草稿', () => {
    const scope = 's:draft-scope-1'
    const c = renderComposerWithEditor(scope)
    act(() => {
      c.appendFileReference('src/a.ts')
      saveHistory(['历史里的第一条提示'])
    })
    typeText(c, '我写了一半的草稿')
    expect(loadDraft(scope)?.prompt).toBeDefined()

    act(() => {
      c.handleKeyDown({ key: 'ArrowUp', preventDefault: vi.fn() } as unknown as ReactKeyboardEvent)
    })
    expect(promptToText(c.promptRef.current as never)).toBe('历史里的第一条提示')
    const stored = loadDraft(scope)
    expect(stored).not.toBeNull()
    expect(promptToText(stored?.prompt ?? [])).toContain('我写了一半的草稿')
    expect(stored?.prompt.map((p) => p.type)).toContain('file')

    act(() => {
      c.handleKeyDown({
        key: 'ArrowDown',
        preventDefault: vi.fn(),
      } as unknown as ReactKeyboardEvent)
    })
    expect(promptToText(c.promptRef.current as never)).toContain('我写了一半的草稿')
    expect(promptToText(loadDraft(scope)?.prompt ?? [])).toContain('我写了一半的草稿')
  })

  it('历史回溯 ↑ 后 ↓ 退出，恢复带 pill 的草稿（不被降级为文本）', () => {
    const c = renderComposerWithEditor()
    act(() => {
      c.appendFileReference('src/a.ts')
      saveHistory(['old'])
    })
    act(() => {
      c.handleKeyDown({ key: 'ArrowUp', preventDefault: vi.fn() } as unknown as ReactKeyboardEvent)
    })
    expect(promptToText(c.promptRef.current as never)).toBe('old')
    act(() => {
      c.handleKeyDown({
        key: 'ArrowDown',
        preventDefault: vi.fn(),
      } as unknown as ReactKeyboardEvent)
    })
    expect(pillTypes(c)).toEqual(['file'])
    expect(promptToText(c.promptRef.current as never)).toContain('src/a.ts')
    act(() => {
      c.send()
    })
    const payload = c.onSend.mock.calls[0]?.[0] as { files: string[] }
    expect(payload.files).toEqual(['src/a.ts'])
  })

  it('提示历史存用户可见文本，不存 snippet/terminal 展开的代码块', () => {
    const c = renderComposerWithEditor()
    act(() => {
      c.appendSnippetReference('src/b.ts', 1, 3, 'SNIPPET-BODY-CODE')
      c.appendTerminalReference('🖥 cmd', 'TERMINAL-OUTPUT')
    })
    typeText(c, '看看这个')
    act(() => {
      c.send()
    })
    const entry = loadHistory()[0] ?? ''
    expect(entry).toContain('看看这个')
    expect(entry).toContain('src/b.ts')
    expect(entry).toContain('🖥 cmd')
    expect(entry).not.toContain('SNIPPET-BODY-CODE')
    expect(entry).not.toContain('TERMINAL-OUTPUT')
    expect(entry).not.toContain('```')
  })
})

describe('useComposer 发送失败还原', () => {
  function sendSecondWhileFirstPending() {
    const c = renderComposerWithEditor()
    typeText(c, '第一条')
    let resolveFirst: (v: boolean) => void = () => {}
    c.onSend.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveFirst = resolve
      }),
    )
    act(() => {
      c.send()
    })
    typeText(c, '第二条')
    c.onSend.mockReturnValueOnce(true)
    act(() => {
      c.send()
    })
    return { c, resolveFirst }
  }
  it('onSend 返回 Promise<false>：文本、file pill、图片与提示历史一并还原', async () => {
    saveHistory([])
    const c = renderComposerWithEditor()
    typeText(c, '修一下')
    act(() => {
      c.appendFileReference('src/a.ts')
    })
    c.onSend.mockResolvedValueOnce(false)
    act(() => {
      c.send()
    })
    expect(c.editor.textContent?.replaceAll('\u200b', '').trim()).toBe('')
    await act(async () => {
      await Promise.resolve()
    })
    expect(c.editor.textContent).toContain('修一下')
    expect(pillTypes(c)).toContain('file')
    expect(loadHistory()).toEqual([])
  })

  it('onSend 同步返回 false：同样还原', () => {
    const c = renderComposerWithEditor()
    typeText(c, '同步失败')
    c.onSend.mockReturnValueOnce(false)
    act(() => {
      c.send()
    })
    expect(c.editor.textContent).toContain('同步失败')
    expect(pillTypes(c)).toEqual([])
  })

  it('onSend 成功（true/undefined）：清空保持，不触发还原', async () => {
    const c = renderComposerWithEditor()
    typeText(c, '成功路径')
    c.onSend.mockResolvedValueOnce(true)
    act(() => {
      c.send()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(c.editor.textContent?.replaceAll('\u200b', '').trim()).toBe('')
    expect(pillTypes(c)).toEqual([])
  })

  it('在途期间用户又敲了字：失败还原不得覆盖新内容', async () => {
    const c = renderComposerWithEditor()
    typeText(c, '第一条')
    let resolveSend: (v: boolean) => void = () => {}
    c.onSend.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveSend = resolve
      }),
    )
    act(() => {
      c.send()
    })
    typeText(c, '接着写的')
    await act(async () => {
      resolveSend(false)
      await Promise.resolve()
    })
    expect(c.editor.textContent).toContain('接着写的')
    expect(c.editor.textContent).not.toContain('第一条')
  })

  it('在途期间又发了一次：第一条失败不再回填（否则盖掉第二次的输入）', async () => {
    const { c, resolveFirst } = sendSecondWhileFirstPending()
    await act(async () => {
      resolveFirst(false)
      await Promise.resolve()
    })
    expect(c.editor.textContent?.replaceAll('\u200b', '').trim()).toBe('')
  })

  it('在途期间别的发送插队：不删除不属于本次的历史条目', async () => {
    saveHistory([])
    const { resolveFirst } = sendSecondWhileFirstPending()
    expect(loadHistory()[0]).toBe('第二条')
    await act(async () => {
      resolveFirst(false)
      await Promise.resolve()
    })
    expect(loadHistory()[0]).toBe('第二条')
  })
})

describe('useComposer 追加指令的清空时机', () => {
  function renderStreamingComposer(onSteer: (m: string) => undefined | Promise<boolean>) {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    document.body.appendChild(editor)
    const { result } = renderHook(
      () =>
        useComposer({
          onSend: vi.fn(),
          onAbort: vi.fn(),
          onSteer,
          isStreaming: true,
          hasHistory: false,
          commands: [],
        }),
      { wrapper: strictWrapper },
    )
    act(() => {
      result.current.editorRef.current = editor
    })
    const type = (text: string) => {
      act(() => {
        editor.appendChild(document.createTextNode(text))
        result.current.handleInput()
      })
    }
    return { result, editor, type }
  }

  it('后端回 steered:false 时输入原样保留（指令没送出去，不能凭空清空）', async () => {
    const { result, type } = renderStreamingComposer(() => Promise.resolve(false))
    type('改用 pnpm 跑测试')

    act(() => {
      result.current.steer()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(promptToText(result.current.promptRef.current as never)).toContain('改用 pnpm')
  })

  it('确认受理后输入才清空（沿用「发出即清空」的体感）', async () => {
    const { result, type } = renderStreamingComposer(() => Promise.resolve(true))
    type('改用 pnpm 跑测试')

    act(() => {
      result.current.steer()
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(promptToText(result.current.promptRef.current as never)).toBe('')
  })

  it('在途期间再点一次不会重复发送（按钮置灰 + ref 挡住同 tick 连击）', async () => {
    let resolveSteer: (ok: boolean) => void = () => {}
    const onSteer = vi.fn(
      (_m: string) => new Promise<boolean>((resolve) => (resolveSteer = resolve)),
    )
    const { result, type } = renderStreamingComposer(onSteer)
    type('改用 pnpm 跑测试')

    act(() => {
      result.current.steer()
    })
    expect(onSteer).toHaveBeenCalledTimes(1)

    act(() => {
      result.current.steer()
    })
    expect(onSteer).toHaveBeenCalledTimes(1)
    expect(result.current.steerPending).toBe(true)

    await act(async () => {
      resolveSteer(true)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.steerPending).toBe(false)
    expect(promptToText(result.current.promptRef.current as never)).toBe('')
  })
})

describe('useComposer 子命令补全浮层', () => {
  const commands: CommandInfo[] = [
    {
      name: 'workflow',
      description: '工作流',
      subcommands: [
        { name: 'list', description: 'list' },
        { name: 'run', description: 'run' },
      ],
    },
  ]

  it('Esc 关掉后不被重检测弹回来', () => {
    const c = renderComposerWithEditor(undefined, commands)
    typeText(c, '/workflow ')
    expect(c.popover()).toBe('subcommand')

    act(() => {
      c.pressKey({ key: 'Escape', preventDefault: vi.fn() } as unknown as ReactKeyboardEvent)
    })

    expect(c.popover()).toBe(null)
  })

  it('关掉后继续打字会重新补全（Esc 只压住当前这段文本）', () => {
    const c = renderComposerWithEditor(undefined, commands)
    typeText(c, '/workflow ')
    act(() => {
      c.pressKey({ key: 'Escape', preventDefault: vi.fn() } as unknown as ReactKeyboardEvent)
    })

    typeText(c, 'li')

    expect(c.popover()).toBe('subcommand')
  })

  it('关掉后回车走发送，不再把输入改写成候选', () => {
    const c = renderComposerWithEditor(undefined, commands)
    typeText(c, '/workflow ')
    act(() => {
      c.pressKey({ key: 'Escape', preventDefault: vi.fn() } as unknown as ReactKeyboardEvent)
    })

    act(() => {
      c.pressKey({ key: 'Enter', preventDefault: vi.fn() } as unknown as ReactKeyboardEvent)
    })

    expect(c.onSend).toHaveBeenCalled()
  })
})

describe('useComposer 跨作用域的在途结果', () => {
  function renderScopedComposer(initialScope: string) {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    document.body.appendChild(editor)
    const onSend = vi.fn()
    const { result, rerender } = renderHook(
      ({ draftScope }: { draftScope: string }) =>
        useComposer({
          onSend,
          onAbort: vi.fn(),
          onSteer: vi.fn(),
          isStreaming: false,
          hasHistory: false,
          commands: [],
          draftScope,
        }),
      { wrapper: strictWrapper, initialProps: { draftScope: initialScope } },
    )
    act(() => {
      result.current.editorRef.current = editor
    })
    const type = (text: string) => {
      act(() => {
        editor.appendChild(document.createTextNode(text))
        result.current.handleInput()
      })
    }
    return { result, rerender, editor, onSend, type }
  }

  it('旧作用域的图片读取失败不把错误行画到新会话', async () => {
    class FailingFileReader {
      onerror: (() => void) | null = null
      onload: (() => void) | null = null
      onabort: (() => void) | null = null
      result: string | null = null
      readAsDataURL() {
        queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal('FileReader', FailingFileReader)
    try {
      const { result, rerender } = renderScopedComposer('s:img-scope-a')
      act(() => {
        result.current.addImage(imageFile())
      })
      rerender({ draftScope: 's:img-scope-b' })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(result.current.imageError).toBeNull()
      expect(result.current.images).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('A→B→A 后失败落地：输入未被触碰时就地回填', async () => {
    saveHistory([])
    const { result, rerender, editor, onSend, type } = renderScopedComposer('s:back-a')
    type('发给 A 的消息')
    let resolveSend: ((v: boolean) => void) | undefined
    onSend.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveSend = resolve
      }),
    )
    act(() => {
      result.current.send()
    })
    expect(editor.textContent?.replaceAll('\u200b', '').trim()).toBe('')
    rerender({ draftScope: 's:back-b' })
    rerender({ draftScope: 's:back-a' })
    await act(async () => {
      resolveSend?.(false)
      await Promise.resolve()
    })

    expect(editor.textContent).toContain('发给 A 的消息')
  })

  it('A→B→A 后失败落地：回到 A 又写了新内容时不覆盖，快照落回 A 的草稿键', async () => {
    saveHistory([])
    const { result, rerender, editor, onSend, type } = renderScopedComposer('s:back-a2')
    type('发给 A 的原始消息')
    let resolveSend: ((v: boolean) => void) | undefined
    onSend.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveSend = resolve
      }),
    )
    act(() => {
      result.current.send()
    })
    rerender({ draftScope: 's:back-b2' })
    rerender({ draftScope: 's:back-a2' })
    type('回到 A 敲的新内容')
    await act(async () => {
      resolveSend?.(false)
      await Promise.resolve()
    })

    expect(editor.textContent).toContain('回到 A 敲的新内容')
    expect(editor.textContent).not.toContain('发给 A 的原始消息')
    const stored = loadDraft('s:back-a2')
    expect(stored).not.toBeNull()
    expect(promptToText(stored?.prompt ?? [])).toContain('发给 A 的原始消息')
  })
})
