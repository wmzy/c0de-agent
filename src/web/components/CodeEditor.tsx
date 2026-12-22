import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { javascript } from '@codemirror/lang-javascript'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { Decoration, type DecorationSet, EditorView, keymap, lineNumbers } from '@codemirror/view'
import { css } from '@linaria/core'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from 'haze-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { LineRange } from '@/contexts/FileSelectionContext.js'
import { useTheme } from '@/contexts/ThemeContext.js'
import { fileAPI, fileKey } from '@/services/file.js'
import { messageOf } from '@/utils/errors.js'

const setHighlightRange = StateEffect.define<LineRange | null>()

const highlightLineDeco = Decoration.line({ class: 'cm-highlight-line' })

const highlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    decos = decos.map(tr.changes)
    for (const e of tr.effects) {
      if (!e.is(setHighlightRange)) continue
      const range = e.value
      if (!range) {
        decos = Decoration.none
        continue
      }
      const doc = tr.state.doc
      const start = Math.max(1, Math.min(range.start, doc.lines))
      const end = Math.max(start, Math.min(range.end, doc.lines))
      const arr = []
      for (let i = start; i <= end; i++) {
        arr.push(highlightLineDeco.range(doc.line(i).from))
      }
      decos = Decoration.set(arr, true)
    }
    return decos
  },
  provide: (f) => EditorView.decorations.from(f),
})

const highlightTheme = EditorView.baseTheme({
  '.cm-highlight-line': {
    backgroundColor: 'rgba(255, 213, 79, 0.22)',
    boxShadow: 'inset 3px 0 0 var(--haze-color-primary, #0969da)',
  },
})

const editorWrap = css`
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
`

const editorBar = css`
  display: flex;
  justify-content: space-between;
  padding: 4px;
`

const editorPath = css`
  font-size: 12px;
`

const editorHost = css`
  flex: 1;
  overflow: auto;
`

const conflictBanner = css`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--haze-color-warning, #9a6700);
  background: color-mix(in oklab, var(--haze-color-warning, #9a6700) 12%, transparent);
  border-bottom: 1px solid color-mix(in oklab, var(--haze-color-warning, #9a6700) 30%, transparent);
`

const conflictActions = css`
  display: flex;
  gap: 6px;
  margin-left: auto;
`

const themeExt = (mode: 'light' | 'dark') => (mode === 'dark' ? oneDark : [])

export function CodeEditor({
  path,
  initial,
  projectId,
  highlightRange,
  onDirtyChange,
}: {
  path: string
  initial: string
  projectId?: string
  highlightRange?: LineRange | null
  onDirtyChange?: (dirty: boolean) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const [dirty, setDirty] = useState(false)
  const { resolved } = useTheme()
  const qc = useQueryClient()

  const baseRef = useRef(initial)
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  const initialRef = useRef(initial)
  initialRef.current = initial
  const lastInitialRef = useRef(initial)
  const [pendingExternal, setPendingExternal] = useState<string | null>(null)
  const [saveConflict, setSaveConflict] = useState<{ disk: string } | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const savingDocRef = useRef<string | null>(null)

  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange
  useEffect(() => {
    onDirtyChangeRef.current?.(dirty)
  }, [dirty])

  const applyContent = useCallback((content: string) => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } })
    baseRef.current = content
    setDirty(false)
    setPendingExternal(null)
    setSaveConflict(null)
  }, [])

  const themeCompartment = useRef(new Compartment())
  const resolvedRef = useRef(resolved)
  resolvedRef.current = resolved

  const prevPathRef = useRef(path)
  useEffect(() => {
    if (!hostRef.current) return
    const pathChanged = prevPathRef.current !== path
    if (pathChanged) {
      prevPathRef.current = path
      baseRef.current = initialRef.current
      lastInitialRef.current = initialRef.current
      setPendingExternal(null)
      setSaveConflict(null)
    }
    const ext = path.split('.').pop()
    const lang = ext === 'ts' || ext === 'js' || ext === 'tsx' || ext === 'jsx' ? javascript() : []
    const view = new EditorView({
      state: EditorState.create({
        doc: baseRef.current,
        extensions: [
          keymap.of([...defaultKeymap, ...historyKeymap]),
          history(),
          lineNumbers(),
          lang as never,
          themeCompartment.current.of(themeExt(resolvedRef.current)),
          highlightField,
          highlightTheme,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) setDirty(true)
          }),
        ],
      }),
      parent: hostRef.current,
    })
    viewRef.current = view
    setDirty(pathChanged ? false : dirtyRef.current)
    return () => view.destroy()
  }, [path])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompartment.current.reconfigure(themeExt(resolved)),
    })
  }, [resolved])

  useEffect(() => {
    if (lastInitialRef.current === initial) return
    lastInitialRef.current = initial
    if (initial === baseRef.current) {
      setPendingExternal(null)
      return
    }
    if (dirtyRef.current) setPendingExternal(initial)
    else applyContent(initial)
  }, [initial, applyContent])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ effects: setHighlightRange.of(highlightRange ?? null) })
    if (!highlightRange) return
    const host = hostRef.current
    if (!host) return
    const doc = view.state.doc
    const lineNo = Math.max(1, Math.min(highlightRange.start, doc.lines))
    const block = view.lineBlockAt(doc.line(lineNo).from)
    host.scrollTop = Math.max(0, block.top - (host.clientHeight - block.height) / 2)
  }, [highlightRange])

  const save = async (force = false) => {
    const doc = viewRef.current?.state.doc.toString() ?? ''
    if (savingDocRef.current !== null) return
    savingDocRef.current = doc
    setSaving(true)
    try {
      await saveImpl(doc, force)
    } finally {
      savingDocRef.current = null
      setSaving(false)
    }
  }

  const saveImpl = async (doc: string, force: boolean) => {
    if (!force) {
      try {
        const disk = await fileAPI.read(path, projectId)
        if (disk.content !== baseRef.current) {
          setSaveConflict({ disk: disk.content })
          return
        }
      } catch (err) {
        const apiErr = err as { status?: number; code?: string }
        if (apiErr?.code === 'BINARY_FILE' || apiErr?.status === 415) {
          setWriteError('文件在磁盘上已是二进制内容，为避免损坏已拒绝覆盖写入')
          return
        }
      }
    }
    try {
      await fileAPI.write(path, doc, projectId)
      baseRef.current = doc
      const unchanged = (viewRef.current?.state.doc.toString() ?? doc) === doc
      if (unchanged) setDirty(false)
      setSaveConflict(null)
      setWriteError(null)
      qc.invalidateQueries({ queryKey: fileKey(path, projectId) })
    } catch (err) {
      setWriteError(messageOf(err))
    }
  }

  return (
    <div className={editorWrap}>
      <div className={editorBar}>
        <span className={editorPath}>{path}</span>
        <Button
          variant="outline"
          onClick={() => void save()}
          disabled={!dirty || saving}
          data-testid="save"
        >
          {saving ? '保存中…' : dirty ? '保存*' : '已保存'}
        </Button>
      </div>

      {pendingExternal !== null && (
        <div className={conflictBanner} data-testid="external-change-banner">
          <span>
            ⚠ 磁盘上的文件已在你编辑期间被修改（可能是 agent
            或其他窗口）。你的未保存修改仍保留在编辑器中，保存时将进行冲突检查。
          </span>
          <div className={conflictActions}>
            <Button
              variant="outline"
              onClick={() => applyContent(pendingExternal)}
              data-testid="external-discard-local"
            >
              放弃本地修改并重载
            </Button>
            <Button
              variant="outline"
              onClick={() => setPendingExternal(null)}
              data-testid="external-keep-local"
            >
              继续编辑
            </Button>
          </div>
        </div>
      )}

      {saveConflict !== null && (
        <div className={conflictBanner} data-testid="save-conflict-banner">
          <span>
            保存冲突：磁盘内容已在你打开文件后被修改（可能是 agent
            或其他窗口）。覆盖保存将丢失那些修改。
          </span>
          <div className={conflictActions}>
            <Button
              variant="outline"
              onClick={() => void save(true)}
              data-testid="conflict-overwrite"
            >
              覆盖保存
            </Button>
            <Button
              variant="outline"
              onClick={() => applyContent(saveConflict.disk)}
              data-testid="conflict-use-disk"
            >
              放弃本地，改用磁盘版本
            </Button>
            <Button
              variant="outline"
              onClick={() => setSaveConflict(null)}
              data-testid="conflict-cancel"
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {writeError !== null && (
        <div className={conflictBanner} data-testid="write-error-banner">
          保存失败：{writeError}
        </div>
      )}

      <div ref={hostRef} className={editorHost} />
    </div>
  )
}
