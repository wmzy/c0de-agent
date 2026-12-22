import { EditorView } from '@codemirror/view'
import { css } from '@linaria/core'
import { useBlocker } from '@native-router/react'
import { useQuery } from '@tanstack/react-query'
import { Button } from 'haze-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CodeEditor } from '@/components/CodeEditor.js'
import { Dialog } from '@/components/Dialog.js'
import { Markdown } from '@/components/Markdown.js'
import { type LineRange, useFileSelection } from '@/contexts/FileSelectionContext.js'
import { useFileReference } from '@/contexts/ReferenceContext.js'
import { useBeforeUnloadGuard } from '@/hooks/useBeforeUnloadGuard.js'
import { getAuthToken } from '@/services/api.js'
import { appendAuthQuery } from '@/services/authUrl.js'
import { encodeFilePath, fileQueryOptions } from '@/services/file.js'
import { ellipsisCss } from '@/styles/shared.js'
import { btnDanger } from '@/styles/tokens.js'
import { messageOfOr } from '@/utils/errors.js'
import { extOf } from '@/utils/format.js'
import { secondaryButton } from '@/views/_shared/bannerStyles.js'
import { errorDetail, errorState, LoadError } from '@/views/_shared/errorState.js'

const wrap = css`
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
`

const header = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  border-bottom: 1px solid var(--haze-color-border);
  font-size: 12px;
  flex-shrink: 0;
`

const pathText = css`
  ${ellipsisCss}
  color: var(--haze-color-text-secondary);
`

const closeBtn = css`
  background: transparent;
  border: none;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  font-size: 14px;
  padding: 0 4px;
  flex-shrink: 0;

  &:hover {
    color: var(--haze-color-text);
  }
`

const contentScroll = css`
  flex: 1;
  overflow: auto;
  min-height: 0;
  min-width: 0;
  position: relative;
`

const quoteBtn = css`
  position: absolute;
  z-index: 10;
  transform: translate(-50%, -100%);
  background: var(--haze-color-bg);
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
  box-shadow: var(--haze-shadow-md);
  white-space: nowrap;
  color: var(--haze-color-text);
  &:hover {
    color: var(--haze-color-primary);
    border-color: var(--haze-color-primary);
  }
`

const mediaImg = css`
  max-width: 100%;
`

const embedFill = css`
  width: 100%;
  height: 100%;
`

const audioFull = css`
  width: 100%;
`

const loadingWrap = css`
  padding: 12px;
`

const refetchErrorBar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  font-size: 12px;
  color: var(--haze-color-text);
  background: var(--haze-color-bg-subtle);
  border-bottom: 1px solid var(--haze-color-border);
  flex-shrink: 0;
`

const refetchErrorText = css`
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
`

const mediaActions = css`
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
`

const binaryTitle = css`
  color: var(--haze-color-text);
  font-size: 13px;
  font-weight: 600;
`

const binaryLink = css`
  color: var(--haze-color-primary);
  font-size: 12px;
`

const hidden = css`
  display: none;
`

const discardActions = css`
  display: flex;
  gap: 8px;
  justify-content: flex-end;
`

const IMG_EXT = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp']
const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'm4a', 'flac']
const VIDEO_EXT = ['mp4', 'webm', 'mov', 'mkv']

export function computeLineRange(
  container: HTMLElement,
  range: Range,
  fullContent: string,
  selText: string,
): { start: number; end: number } {
  const precise = cmLineRange(container, range)
  if (precise) return precise
  if (fullContent && selText) {
    const idx = fullContent.indexOf(selText)
    if (idx >= 0) {
      const start = fullContent.slice(0, idx).split('\n').length
      const end = start + selText.split('\n').length - 1
      return { start, end }
    }
  }
  return { start: 1, end: 1 }
}

function cmLineRange(container: HTMLElement, range: Range): { start: number; end: number } | null {
  const lineElOf = (node: Node | undefined | null): HTMLElement | null => {
    if (!node) return null
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
    return el?.closest('.cm-line') ?? null
  }
  const startEl = lineElOf(range.startContainer)
  if (!startEl || !container.contains(startEl)) return null
  const view = EditorView.findFromDOM(startEl)
  if (!view) return null
  try {
    const doc = view.state.doc
    const startPos = view.posAtDOM(range.startContainer, range.startOffset)
    const endEl = lineElOf(range.endContainer)
    const endPos =
      endEl && EditorView.findFromDOM(endEl) === view
        ? view.posAtDOM(range.endContainer, range.endOffset)
        : startPos
    const a = doc.lineAt(startPos).number
    const b = doc.lineAt(endPos).number
    return a <= b ? { start: a, end: b } : { start: b, end: a }
  } catch {
    return null
  }
}

const CHAT_SESSION_ROUTE = /^\/projects\/([^/]+)\/sessions\/[^/]+\/?$/

function chatSessionProject(path: string): string | null {
  return CHAT_SESSION_ROUTE.exec(path.split(/[?#]/)[0] ?? '')?.[1] ?? null
}

export function FilePreview({ projectId, path }: { projectId: string; path: string }) {
  const { closeFile, openFile, revealRange, registerGuard, registerDirtyProbe } = useFileSelection()
  const fileRef = useFileReference()
  const [dirty, setDirty] = useState(false)
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  const [pendingDiscard, setPendingDiscard] = useState<
    { kind: 'close' } | { kind: 'switch'; path: string; range?: LineRange } | null
  >(null)

  const [mediaFailed, setMediaFailed] = useState(false)
  const [mediaReloadKey, setMediaReloadKey] = useState(0)

  const blocker = useBlocker((to, from) => {
    if (!dirtyRef.current) return true
    const target = chatSessionProject(to)
    return target !== null && target === chatSessionProject(from)
  })

  useBeforeUnloadGuard(dirty)

  const apiRef = useRef(fileRef)
  apiRef.current = fileRef
  const contentRef = useRef<HTMLDivElement>(null)
  const quoteBtnRef = useRef<HTMLButtonElement>(null)
  const selectedTextRef = useRef('')
  const selectedRangeRef = useRef<{ start: number; end: number }>({ start: 1, end: 1 })

  const ext = extOf(path)
  const isMedia =
    IMG_EXT.includes(ext) || AUDIO_EXT.includes(ext) || VIDEO_EXT.includes(ext) || ext === 'pdf'

  const token = getAuthToken()
  const rawPath = `/api/files/${encodeFilePath(path)}/raw`
  const mediaQuery = appendAuthQuery(rawPath, token, projectId ? { projectId } : undefined)

  const q = useQuery({
    ...fileQueryOptions(path, projectId),
    enabled: !isMedia,
  })
  const fullContentRef = useRef('')
  fullContentRef.current = q.data?.content ?? ''

  let body: React.ReactNode
  if (isMedia) {
    const mediaSrc = appendAuthQuery(rawPath, token, {
      ...(projectId ? { projectId } : {}),
      _r: mediaReloadKey,
    })
    if (mediaFailed) {
      body = (
        <LoadError
          title="预览加载失败"
          detail="无法加载该文件（可能已被删除、移动，或访问令牌已过期）。"
          testId="file-preview-error"
        >
          <div className={mediaActions}>
            <button
              type="button"
              className={secondaryButton}
              onClick={() => {
                setMediaFailed(false)
                setMediaReloadKey((k) => k + 1)
              }}
              data-testid="file-preview-retry"
            >
              重试
            </button>
            <a
              className={binaryLink}
              href={mediaSrc}
              target="_blank"
              rel="noreferrer"
              data-testid="file-preview-raw-link"
            >
              在新标签页打开原始文件
            </a>
          </div>
        </LoadError>
      )
    } else if (IMG_EXT.includes(ext)) {
      body = (
        <img
          key={mediaReloadKey}
          src={mediaSrc}
          alt={path}
          className={mediaImg}
          onError={() => setMediaFailed(true)}
        />
      )
    } else if (ext === 'pdf') {
      body = (
        <object
          key={mediaReloadKey}
          data={mediaSrc}
          type="application/pdf"
          className={embedFill}
          data-testid="pdf-preview"
          onError={() => setMediaFailed(true)}
        >
          <LoadError title="PDF 预览不可用" testId="pdf-fallback" alert={false}>
            <a className={binaryLink} href={mediaSrc} target="_blank" rel="noreferrer">
              在新标签页打开原始文件
            </a>
          </LoadError>
        </object>
      )
    } else if (AUDIO_EXT.includes(ext)) {
      body = (
        <audio
          key={mediaReloadKey}
          controls
          src={mediaSrc}
          className={audioFull}
          data-testid="audio-preview"
          onError={() => setMediaFailed(true)}
        >
          <track kind="captions" />
        </audio>
      )
    } else {
      body = (
        <video
          key={mediaReloadKey}
          controls
          src={mediaSrc}
          className={mediaImg}
          data-testid="video-preview"
          onError={() => setMediaFailed(true)}
        >
          <track kind="captions" />
        </video>
      )
    }
  } else if (q.isLoading) {
    body = <div className={loadingWrap}>加载中…</div>
  } else if (q.isError && !q.data) {
    const err = q.error as { message?: string; code?: string } | null
    if (err?.code === 'BINARY_FILE') {
      body = (
        <div className={errorState} data-testid="file-preview-binary">
          <span className={binaryTitle}>这是二进制文件</span>
          <span className={errorDetail}>{messageOfOr(err, '不能以文本方式显示或编辑。')}</span>
          <a
            className={binaryLink}
            href={mediaQuery}
            target="_blank"
            rel="noreferrer"
            data-testid="file-preview-binary-link"
          >
            打开原始文件
          </a>
        </div>
      )
    } else {
      body = (
        <LoadError
          title="文件读取失败"
          detail={messageOfOr(q.error, '无法读取该文件内容。')}
          onRetry={() => void q.refetch()}
          retryTestId="file-preview-retry"
          testId="file-preview-error"
        />
      )
    }
  } else if (!q.data) {
    body = <div className={loadingWrap}>无内容</div>
  } else if (['md', 'markdown'].includes(ext)) {
    body = <Markdown content={q.data.content} />
  } else {
    body = (
      <CodeEditor
        projectId={projectId}
        path={path}
        initial={q.data.content}
        highlightRange={revealRange ?? null}
        onDirtyChange={setDirty}
      />
    )
  }

  const checkSelection = useCallback(() => {
    const btn = quoteBtnRef.current
    if (!btn) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      btn.style.display = 'none'
      selectedTextRef.current = ''
      return
    }
    const text = sel.toString().trim()
    if (!text) {
      btn.style.display = 'none'
      selectedTextRef.current = ''
      return
    }
    const range = sel.getRangeAt(0)
    const container = contentRef.current
    if (!container?.contains(range.commonAncestorContainer)) {
      btn.style.display = 'none'
      selectedTextRef.current = ''
      return
    }
    const rect = range.getBoundingClientRect()
    const containerRect = container.getBoundingClientRect()
    btn.style.left = `${rect.left - containerRect.left + rect.width / 2}px`
    btn.style.top = `${rect.top - containerRect.top}px`
    btn.style.display = 'block'
    selectedTextRef.current = text
    selectedRangeRef.current = computeLineRange(container, range, fullContentRef.current, text)
  }, [])

  const handleQuote = useCallback(() => {
    if (!selectedTextRef.current || !apiRef.current) return
    const { start, end } = selectedRangeRef.current
    apiRef.current.insertSnippetReference(path, start, end, selectedTextRef.current)
    window.getSelection()?.removeAllRanges()
    const btn = quoteBtnRef.current
    if (btn) btn.style.display = 'none'
    selectedTextRef.current = ''
  }, [path])

  // biome-ignore lint/correctness/useExhaustiveDependencies: path 变化即需隐藏按钮
  useEffect(() => {
    const btn = quoteBtnRef.current
    if (btn) btn.style.display = 'none'
    selectedTextRef.current = ''
  }, [path])

  // biome-ignore lint/correctness/useExhaustiveDependencies: path 变化即需复位本地态
  useEffect(() => {
    setMediaFailed(false)
    setMediaReloadKey(0)
  }, [path])

  useEffect(() => {
    if (isMedia) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const onSelectionChange = () => {
      clearTimeout(timer)
      timer = setTimeout(checkSelection, 150)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [checkSelection, isMedia])

  const handleClose = useCallback(() => {
    if (dirty) setPendingDiscard({ kind: 'close' })
    else closeFile()
  }, [dirty, closeFile])

  const pathRef = useRef(path)
  pathRef.current = path

  useEffect(() => {
    registerGuard?.((next) => {
      if (!dirtyRef.current) return true
      if (next && next.path === pathRef.current) return true
      setPendingDiscard(
        next ? { kind: 'switch', path: next.path, range: next.range } : { kind: 'close' },
      )
      return false
    })
    return () => registerGuard?.(null)
  }, [registerGuard])

  useEffect(() => {
    registerDirtyProbe?.(() => dirtyRef.current)
    return () => registerDirtyProbe?.(null)
  }, [registerDirtyProbe])

  const handleDiscard = useCallback(() => {
    const pending = pendingDiscard
    setPendingDiscard(null)
    if (!pending) return
    dirtyRef.current = false
    setDirty(false)
    if (pending.kind === 'close') closeFile()
    else openFile(pending.path, pending.range)
  }, [pendingDiscard, closeFile, openFile])

  return (
    <div className={wrap}>
      <header className={header}>
        <span className={pathText} data-testid="preview-path">
          {path}
        </span>
        <button type="button" className={closeBtn} onClick={handleClose} aria-label="关闭预览">
          ✕
        </button>
      </header>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 预览内容区需捕获 mouseup 检测选区 */}
      <div
        className={contentScroll}
        data-testid="preview-content"
        ref={contentRef}
        onMouseUp={isMedia ? undefined : checkSelection}
        onScroll={() => {
          const btn = quoteBtnRef.current
          if (btn) btn.style.display = 'none'
        }}
      >
        {q.data && q.isError && (
          <div className={refetchErrorBar} role="alert" data-testid="file-preview-refetch-error">
            <span className={refetchErrorText}>
              内容可能有更新，但重新读取失败：{messageOfOr(q.error, '未知原因')}
              。下面显示的仍是上次读取到的内容。
            </span>
            <button
              type="button"
              className={secondaryButton}
              onClick={() => void q.refetch()}
              data-testid="file-preview-refetch-retry"
            >
              重新读取
            </button>
          </div>
        )}
        {body}
        <button
          type="button"
          className={`${quoteBtn} ${hidden}`}
          ref={quoteBtnRef}
          data-testid="quote-selection"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleQuote}
        >
          引用到对话
        </button>
      </div>
      <Dialog
        open={pendingDiscard !== null}
        onClose={() => setPendingDiscard(null)}
        title="放弃未保存的修改？"
        width="min(380px, 92vw)"
        testId="discard-dialog"
        footer={
          <div className={discardActions}>
            <Button
              data-testid="discard-cancel"
              variant="outline"
              onClick={() => setPendingDiscard(null)}
            >
              取消
            </Button>
            <Button
              data-testid="discard-confirm"
              onClick={handleDiscard}
              className={btnDanger}
              variant="outline"
            >
              放弃修改
            </Button>
          </div>
        }
      >
        <div>
          {pendingDiscard?.kind === 'switch'
            ? `「${path}」有未保存的修改，切换到「${pendingDiscard.path}」将丢弃这些修改。`
            : `「${path}」有未保存的修改，关闭预览将丢弃这些修改。`}
        </div>
      </Dialog>
      <Dialog
        open={blocker.state != null}
        onClose={() => blocker.reset()}
        title="放弃未保存的修改？"
        width="min(380px, 92vw)"
        testId="preview-nav-discard-dialog"
        footer={
          <div className={discardActions}>
            <Button data-testid="preview-nav-stay" variant="solid" onClick={() => blocker.reset()}>
              留下
            </Button>
            <Button
              data-testid="preview-nav-leave"
              onClick={() => blocker.proceed()}
              className={btnDanger}
              variant="outline"
            >
              离开
            </Button>
          </div>
        }
      >
        <div>{`「${path}」有未保存的修改，离开当前页面将丢弃这些修改。`}</div>
      </Dialog>
    </div>
  )
}
