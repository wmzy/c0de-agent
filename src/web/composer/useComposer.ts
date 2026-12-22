import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { loadDraft, saveDraft } from '@/composer/draft.js'
import {
  currentCursor,
  decorateWorkflowz,
  parseFromDOM,
  reconcile,
} from '@/composer/editor-sync.js'
import {
  canNavigateHistoryAtCursor,
  loadHistory,
  navigatePromptHistory,
  prependHistoryEntry,
  saveHistory,
} from '@/composer/history.js'
import {
  LARGE_PASTE_BREAKS,
  LARGE_PASTE_CHARS,
  normalizePaste,
  pasteMode,
} from '@/composer/paste.js'
import type { ComposerSendPayload, ImagePart, Prompt, TextPart } from '@/composer/types.js'
import {
  atTokenRange,
  clonePromptParts,
  DEFAULT_PROMPT,
  isPromptEmpty,
  promptToMessageText,
  promptToText,
  replacePromptRange,
  snippetLabel,
  textPrompt,
} from '@/composer/types.js'
import type { CommandInfo } from '@/hooks/useCommands.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { BYTES_PER_MB, formatMb } from '@/utils/format.js'

type PopoverState = 'slash' | 'subcommand' | 'at' | 'workflow' | null

type UseComposerOptions = {
  onSend: (payload: ComposerSendPayload) => boolean | undefined | Promise<boolean | undefined>
  onAbort?: () => void
  onSteer?: (message: string) => boolean | undefined | Promise<boolean | undefined>
  isStreaming: boolean
  busy?: boolean
  hasHistory: boolean
  commands?: CommandInfo[]
  draftScope?: string
}

const MAX_IMAGE_BYTES = 8 * BYTES_PER_MB
const MAX_IMAGE_COUNT = 6

function detectSubcommand(
  text: string,
  commands: readonly CommandInfo[] | undefined,
): { cmd: string; query: string } | null {
  const m = text.match(/^\/(\S+)\s+(\S*)$/)
  if (!m) return null
  const cmd = commands?.find((c) => c.name === m[1])
  if (!cmd?.subcommands?.length) return null
  return { cmd: m[1] ?? '', query: m[2] ?? '' }
}

function textPart(content: string): TextPart {
  return { type: 'text', content, start: 0, end: content.length }
}

function validateImage(file: File, currentCount: number): string | null {
  if (currentCount >= MAX_IMAGE_COUNT) {
    return `最多添加 ${MAX_IMAGE_COUNT} 张图片（当前已有 ${currentCount} 张）`
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return `图片 ${file.name || '未命名'} 大小 ${formatMb(file.size)} 超过上限 ${MAX_IMAGE_BYTES / BYTES_PER_MB}MB`
  }
  if (file.size === 0) return '图片内容为空'
  return null
}

function readImagePart(file: File): Promise<ImagePart> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = reader.result as string
      const commaIdx = dataUrl.indexOf(',')
      resolve({ type: 'image', mediaType: file.type, data: dataUrl.slice(commaIdx + 1) })
    }
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

function useComposer({
  onSend,
  onAbort,
  onSteer,
  isStreaming,
  busy = false,
  hasHistory: _hasHistory,
  commands,
  draftScope,
}: UseComposerOptions) {
  const editorRef = useRef<HTMLDivElement>(null)
  const promptRef = useRef<Prompt>(DEFAULT_PROMPT)
  const mirrorRef = useRef({ input: false })
  const composingRef = useRef(false)
  const [images, setImages] = useState<ImagePart[]>([])
  const [imageError, setImageError] = useState<string | null>(null)
  const imagesRef = useRef<ImagePart[]>([])
  imagesRef.current = images
  const pendingImagesRef = useRef(0)
  const [popover, setPopover] = useState<PopoverState>(null)
  const [popoverQuery, setPopoverQuery] = useState('')
  const [subcommandCmd, setSubcommandCmd] = useState<string | null>(null)
  const [showPasteConfirm, setShowPasteConfirm] = useState<{
    text: string
    chars: number
    lines: number
  } | null>(null)
  const [isEmpty, setIsEmpty] = useState(true)
  const steerPendingRef = useRef(false)
  const [steerPending, setSteerPending] = useState(false)
  const sendGuard = useScopeGuard()
  const scopeGuard = useScopeGuard(draftScope)

  const commandsRef = useRef<CommandInfo[] | undefined>(commands)
  commandsRef.current = commands

  const dismissedPopoverRef = useRef<string | null>(null)

  useEffect(() => {
    if (!commands?.length) return
    const text = promptToText(promptRef.current)
    if (dismissedPopoverRef.current === text) return
    if (popover === 'subcommand' || popover === 'workflow') return
    const detected = detectSubcommand(text, commands)
    if (!detected) return
    setPopover('subcommand')
    setPopoverQuery(detected.query)
    setSubcommandCmd(detected.cmd)
  }, [commands, popover])

  const indexRef = useRef(-1)
  const draftRef = useRef<Prompt | null>(null)
  const resetHistory = useCallback(() => {
    indexRef.current = -1
    draftRef.current = null
  }, [])

  useLayoutEffect(() => {
    if (editorRef.current && editorRef.current.childNodes.length === 0) {
      editorRef.current.appendChild(document.createTextNode('\u200B'))
    }
  }, [])

  const readPrompt = useCallback((): Prompt => {
    if (!editorRef.current) return DEFAULT_PROMPT
    return parseFromDOM(editorRef.current)
  }, [])

  const draftScopeRef = useRef(draftScope)
  draftScopeRef.current = draftScope
  const draftRestoredRef = useRef(false)

  const persistDraft = useCallback(() => {
    const scope = draftScopeRef.current
    if (!scope || !draftRestoredRef.current) return
    saveDraft(scope, promptRef.current, imagesRef.current)
  }, [])

  const handleInput = useCallback(() => {
    if (!editorRef.current) return
    const prompt = parseFromDOM(editorRef.current)
    promptRef.current = prompt
    setIsEmpty(isPromptEmpty(prompt))
    resetHistory()

    const text = promptToText(prompt)
    const cursor = currentCursor(editorRef.current)
    dismissedPopoverRef.current = null

    const slashMatch = text.match(/^\/(\S*)$/)
    const atMatch = text.substring(0, cursor).match(/@(\S*)$/)
    const workflowMatch = text.match(/^\/workflow\s+(run|show|create|edit)\s+(\S*)$/)
    const detected = detectSubcommand(text, commandsRef.current)
    if (workflowMatch) {
      setPopover('workflow')
      setPopoverQuery(workflowMatch[2] ?? '')
    } else if (detected) {
      setPopover('subcommand')
      setPopoverQuery(detected.query)
      setSubcommandCmd(detected.cmd)
    } else if (slashMatch) {
      setPopover('slash')
      setPopoverQuery(slashMatch[1] ?? '')
    } else if (atMatch) {
      setPopover('at')
      setPopoverQuery(atMatch[1] ?? '')
    } else if (popover) {
      setPopover(null)
      setPopoverQuery('')
    }

    decorateWorkflowz(editorRef.current)
    persistDraft()
  }, [popover, resetHistory, persistDraft])

  const setPromptExternal = useCallback(
    (prompt: Prompt, cursorAtEnd = false, persist = true) => {
      if (!editorRef.current) return
      mirrorRef.current.input = true
      if (cursorAtEnd) {
        const totalLen = promptToText(prompt).length
        reconcile(editorRef.current, prompt, totalLen)
      } else {
        const cursor = currentCursor(editorRef.current)
        reconcile(editorRef.current, prompt, prompt === DEFAULT_PROMPT ? 0 : cursor)
      }
      promptRef.current = prompt
      setIsEmpty(isPromptEmpty(prompt))
      if (editorRef.current) decorateWorkflowz(editorRef.current)
      if (persist) persistDraft()
    },
    [persistDraft],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: setImages 是 useState 的稳定 setter，列进依赖是为了让「还原哪些附件」显式可见
  useEffect(() => {
    pendingImagesRef.current = 0
    draftRestoredRef.current = false
    const stored = draftScope ? loadDraft(draftScope) : null
    setPromptExternal(stored?.prompt ?? DEFAULT_PROMPT, true)
    setImages(stored?.images ?? [])
    setImageError(null)
    setShowPasteConfirm(null)
    setPopover(null)
    setPopoverQuery('')
    setSubcommandCmd(null)
    resetHistory()
    draftRestoredRef.current = true
  }, [draftScope, setPromptExternal, setImages, resetHistory])

  // biome-ignore lint/correctness/useExhaustiveDependencies: images 不在回调体里（persistDraft 经 imagesRef 读），但附件变化必须触发这次回写
  useEffect(() => {
    persistDraft()
  }, [images, persistDraft])

  const insertSlash = useCallback(
    (name: string) => {
      setPromptExternal(textPrompt(`/${name} `), true)
      setPopover(null)
      editorRef.current?.focus()
      return true
    },
    [setPromptExternal],
  )

  const insertWorkflow = useCallback(
    (name: string) => {
      const text = promptToText(promptRef.current)
      const match = text.match(/^(\/workflow\s+(?:run|show|create|edit)\s+)\S*$/)
      const prefix = match?.[1] ?? `/workflow run `
      setPromptExternal(textPrompt(`${prefix}${name} `), true)
      setPopover(null)
      editorRef.current?.focus()
      return true
    },
    [setPromptExternal],
  )

  const insertSubcommand = useCallback(
    (sub: string) => {
      if (!subcommandCmd) return false
      setPromptExternal(textPrompt(`/${subcommandCmd} ${sub} `), true)
      setPopover(null)
      setSubcommandCmd(null)
      editorRef.current?.focus()
      return true
    },
    [setPromptExternal, subcommandCmd],
  )

  const replaceAtToken = useCallback(
    (part: Prompt[number], options?: { reopenAtQuery?: string }): boolean => {
      const prompt = promptRef.current
      if (!editorRef.current) return false
      const cursor = currentCursor(editorRef.current)
      const range = atTokenRange(promptToText(prompt), cursor)
      if (!range) return false
      setPromptExternal(replacePromptRange(prompt, range.start, range.end, [part]), true)
      const reopenAtQuery = options?.reopenAtQuery
      if (reopenAtQuery !== undefined) {
        setPopover('at')
        setPopoverQuery(reopenAtQuery)
      } else {
        setPopover(null)
      }
      editorRef.current.focus()
      return true
    },
    [setPromptExternal],
  )

  const insertFile = useCallback(
    (path: string) =>
      replaceAtToken({ type: 'file', path, content: path, start: 0, end: path.length }),
    [replaceAtToken],
  )

  const insertAtDirectory = useCallback(
    (path: string): boolean => replaceAtToken(textPart(`@${path}/`), { reopenAtQuery: `${path}/` }),
    [replaceAtToken],
  )

  const insertAgentToken = useCallback(
    (name: string) => replaceAtToken(textPart(`@${name} `)),
    [replaceAtToken],
  )

  const appendPill = useCallback(
    (pill: Prompt[number]) => {
      const prompt = promptRef.current
      const parts = clonePromptParts(prompt)
      const text = promptToText(prompt)
      if (text.length > 0 && !text.endsWith(' ')) {
        parts.push(textPart(' '))
      }
      parts.push(pill)
      parts.push(textPart(' '))
      setPromptExternal(parts, true)
      editorRef.current?.focus()
    },
    [setPromptExternal],
  )

  const appendFileReference = useCallback(
    (path: string) => {
      appendPill({ type: 'file', path, content: path, start: 0, end: path.length })
    },
    [appendPill],
  )

  const appendSnippetReference = useCallback(
    (path: string, lineStart: number, lineEnd: number, snippet: string) => {
      const label = snippetLabel(path, lineStart, lineEnd)
      appendPill({
        type: 'snippet',
        path,
        lineStart,
        lineEnd,
        label,
        snippet,
        start: 0,
        end: label.length,
      })
    },
    [appendPill],
  )

  const appendTerminalReference = useCallback(
    (label: string, content: string) => {
      appendPill({ type: 'terminal', label, content, start: 0, end: label.length })
    },
    [appendPill],
  )

  const insertPromptText = useCallback(
    (text: string) => {
      const prompt = promptRef.current
      const current = promptToText(prompt)
      const parts = clonePromptParts(prompt)
      parts.push({
        type: 'text',
        content: current.length > 0 ? `\n${text}` : text,
        start: 0,
        end: text.length,
      })
      setPromptExternal(parts, true)
      editorRef.current?.focus()
    },
    [setPromptExternal],
  )

  const addImage = useCallback(
    (file: File) => {
      const inFlight = pendingImagesRef.current
      const err = validateImage(file, imagesRef.current.length + inFlight)
      setImageError(err)
      if (err) return
      pendingImagesRef.current = inFlight + 1
      const gen = scopeGuard.token()
      void readImagePart(file)
        .then((part) => {
          pendingImagesRef.current = Math.max(0, pendingImagesRef.current - 1)
          if (scopeGuard.stale(gen)) return
          const next = [...imagesRef.current, part]
          imagesRef.current = next
          setImages(next)
        })
        .catch(() => {
          pendingImagesRef.current = Math.max(0, pendingImagesRef.current - 1)
          if (scopeGuard.stale(gen)) return
          setImageError('读取图片失败')
        })
    },
    [scopeGuard],
  )

  const insertText = useCallback((raw: string, takeFocus: boolean) => {
    if (!raw) return
    const normalized = normalizePaste(raw)
    const chars = raw.length
    const lines = raw.split('\n').length
    if (
      pasteMode(raw) === 'manual' &&
      (chars >= LARGE_PASTE_CHARS || lines >= LARGE_PASTE_BREAKS)
    ) {
      setShowPasteConfirm({ text: normalized, chars, lines })
      return
    }
    if (takeFocus) editorRef.current?.focus()
    document.execCommand('insertText', false, normalized)
  }, [])

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      for (const item of Array.from(e.clipboardData.items)) {
        if (!item.type.startsWith('image/')) continue
        const file = item.getAsFile()
        if (!file) continue
        e.preventDefault()
        addImage(file)
      }
      const text = e.clipboardData.getData('text/plain')
      if (!text) return
      e.preventDefault()
      insertText(text, false)
    },
    [addImage, insertText],
  )

  const confirmPaste = useCallback(() => {
    const pending = showPasteConfirm
    setShowPasteConfirm(null)
    if (!pending) return
    editorRef.current?.focus()
    document.execCommand('insertText', false, pending.text)
  }, [showPasteConfirm])

  const cancelPaste = useCallback(() => {
    setShowPasteConfirm(null)
    editorRef.current?.focus()
  }, [])

  const removeImage = useCallback((idx: number) => {
    setImages((prev) => prev.filter((_, i) => i !== idx))
    setImageError(null)
  }, [])

  const send = useCallback(() => {
    if (busy) return
    if (isStreaming) {
      onAbort?.()
      return
    }
    const prompt = readPrompt()
    if (isPromptEmpty(prompt) && images.length === 0) return
    const text = promptToMessageText(prompt)
    const files = prompt.flatMap((p) => (p.type === 'file' ? [p.path] : []))
    const payload = { text, files, images, prompt }
    const snapshot = { prompt: clonePromptParts(prompt), images }
    const visible = promptToText(prompt)
    const historyBefore = visible.trim() ? loadHistory() : null
    const outcome = onSend(payload)
    sendGuard.invalidate()
    const attempt = sendGuard.token()
    const scopeGen = scopeGuard.token()
    const scopeAtSend = draftScopeRef.current
    if (visible.trim()) saveHistory(prependHistoryEntry(loadHistory(), visible))
    setImages([])
    setImageError(null)
    setPromptExternal(DEFAULT_PROMPT)
    resetHistory()
    const restoreInPlace = (): boolean => {
      const untouched = isPromptEmpty(readPrompt()) && imagesRef.current.length === 0
      if (!untouched) return false
      setPromptExternal(snapshot.prompt, true)
      setImages(snapshot.images)
      setImageError(null)
      if (visible.trim()) {
        const entries = loadHistory()
        if (historyBefore && entries[0] !== historyBefore[0] && entries[0] === visible.trim()) {
          saveHistory(entries.slice(1))
        }
      }
      editorRef.current?.focus()
      return true
    }
    const restore = () => {
      if (sendGuard.stale(attempt)) return
      if (scopeGuard.stale(scopeGen)) {
        if (scopeAtSend && draftScopeRef.current === scopeAtSend) {
          if (!restoreInPlace()) saveDraft(scopeAtSend, snapshot.prompt, snapshot.images)
        } else if (scopeAtSend) {
          saveDraft(scopeAtSend, snapshot.prompt, snapshot.images)
        }
        return
      }
      restoreInPlace()
    }
    if (outcome === false) {
      restore()
      return
    }
    if (outcome && typeof (outcome as Promise<boolean | undefined>).then === 'function') {
      void (outcome as Promise<boolean | undefined>).then((ok) => {
        if (ok === false) restore()
      })
    }
  }, [
    busy,
    isStreaming,
    onAbort,
    onSend,
    readPrompt,
    images,
    setPromptExternal,
    resetHistory,
    scopeGuard,
    sendGuard,
  ])

  const steer = useCallback(() => {
    if (busy || !onSteer) return
    if (steerPendingRef.current) return
    const prompt = readPrompt()
    if (isPromptEmpty(prompt)) return
    const text = promptToMessageText(prompt)
    sendGuard.invalidate()
    const scopeGen = scopeGuard.token()
    const visible = promptToText(prompt)
    const clear = () => {
      if (scopeGuard.stale(scopeGen)) return
      if (promptToText(readPrompt()) !== visible) return
      setPromptExternal(DEFAULT_PROMPT)
      resetHistory()
    }
    const done = () => {
      steerPendingRef.current = false
      setSteerPending(false)
    }
    steerPendingRef.current = true
    setSteerPending(true)
    const outcome = onSteer(text)
    if (outcome === false) {
      done()
      return
    }
    if (outcome && typeof (outcome as Promise<boolean | undefined>).then === 'function') {
      void (outcome as Promise<boolean | undefined>)
        .then((ok) => {
          if (ok !== false) clear()
        })
        .finally(done)
    } else {
      clear()
      done()
    }
  }, [busy, readPrompt, onSteer, setPromptExternal, resetHistory, scopeGuard, sendGuard])

  const dismissPopover = useCallback(() => {
    dismissedPopoverRef.current = promptToText(promptRef.current)
    setPopover(null)
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent, popoverSuppressed = false) => {
      if (composingRef.current) return
      const popoverActive = !!popover && !popoverSuppressed
      if (e.key === 'Enter' && !e.shiftKey && !popoverActive) {
        e.preventDefault()
        if (isStreaming) steer()
        else send()
        return
      }
      if (e.key === 'Escape' && popover) {
        dismissPopover()
        e.preventDefault()
        return
      }
      if (!popoverActive && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && editorRef.current) {
        const text = promptToText(promptRef.current)
        const cursor = currentCursor(editorRef.current)
        const inHistory = indexRef.current !== -1
        const canNav = canNavigateHistoryAtCursor(
          e.key === 'ArrowUp' ? 'up' : 'down',
          text,
          cursor,
          inHistory,
        )
        if (canNav) {
          e.preventDefault()
          if (indexRef.current === -1) draftRef.current = promptRef.current
          const result = navigatePromptHistory({
            entries: loadHistory(),
            currentIndex: indexRef.current,
            direction: e.key === 'ArrowUp' ? 'up' : 'down',
            draft: promptToText(draftRef.current ?? DEFAULT_PROMPT),
          })
          if (result && 'entry' in result) {
            indexRef.current = result.index
            setPromptExternal(textPrompt(result.entry), false, false)
          } else if (result && 'reset' in result) {
            indexRef.current = -1
            setPromptExternal(draftRef.current ?? DEFAULT_PROMPT)
          }
        }
      }
    },
    [popover, send, steer, setPromptExternal, isStreaming, dismissPopover],
  )

  return {
    editorRef,
    composingRef,
    promptRef,
    setPromptExternal,
    setImages,
    images,
    imageError,
    popover,
    popoverQuery,
    subcommandCmd,
    showPasteConfirm,
    handleInput,
    handleKeyDown,
    handlePaste,
    insertText,
    confirmPaste,
    cancelPaste,
    addImage,
    removeImage,
    insertSlash,
    insertSubcommand,
    insertWorkflow,
    insertFile,
    insertAtDirectory,
    insertAgentToken,
    appendFileReference,
    appendSnippetReference,
    appendTerminalReference,
    insertPromptText,
    send,
    steer,
    steerPending,
    setPopover,
    dismissPopover,
    isEmpty,
  }
}

export type { PopoverState }
export { useComposer }
