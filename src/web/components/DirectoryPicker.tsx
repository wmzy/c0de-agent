import { css } from '@linaria/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  activeTreeNavigation,
  cleanPickerInput,
  createDirectorySearch,
  currentPickerSuggestions,
  displayPickerPath,
  nextSuggestionIndex,
  pickerParent,
  pickerRoot,
} from '@/components/directory-picker-domain.js'
import { FileTree, type TreeNode } from '@/components/FileTree.js'
import { LoadErrorNotice } from '@/components/LoadErrorNotice.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import { findNode } from '@/components/tree-utils.js'
import { useDirectoryTree } from '@/components/useDirectoryTree.js'
import { useDebouncedValue } from '@/hooks/useDebouncedValue.js'
import { useDismiss } from '@/hooks/useDismiss.js'
import { filesystemAPI } from '@/services/filesystem.js'
import { ellipsisCss } from '@/styles/shared.js'
import { inputStyle } from '@/styles/tokens.js'
import { comboboxKeyAction } from '@/utils/combobox-keys.js'
import { messageOfOr } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const container = css`
  position: relative;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
`

const pathRow = css`
  position: relative;
  display: flex;
  gap: 6px;
`

const input = css`
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  font-size: 13px;
  &:focus {
    outline: none;
    border-color: var(--haze-color-primary);
  }
`

const actions = css`
  display: flex;
  flex-shrink: 0;
  gap: 4px;
`

const actionBtn = css`
  padding: 6px 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  cursor: pointer;
  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-text);
  }
`

const suggestions = css`
  position: absolute;
  z-index: 20;
  top: 38px;
  left: 0;
  right: 0;
  display: flex;
  flex-direction: column;
  padding: 4px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  box-shadow: var(--haze-shadow-md);
  max-height: 220px;
  overflow-y: auto;
`

const suggestion = css`
  ${ellipsisCss}
  padding: 6px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  &:hover,
  &[data-active] {
    color: var(--haze-color-text);
    background: var(--haze-color-bg-subtle);
  }
`

const browser = css`
  position: relative;
  min-height: 0;
  flex: 1;
  max-height: 280px;
  overflow: auto;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: transparent;
`

const state = css`
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
  pointer-events: none;
`

const errorOverlay = css`
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
`

const selectionBar = css`
  ${ellipsisCss}
  flex-shrink: 0;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

type Suggestion = { absolute: string; type: 'directory' }

type DirectoryPickerProps = {
  value: string
  onChange: (value: string) => void
  onKeyDown?: (e: React.KeyboardEvent) => void
  mode?: 'directory'
  start?: string
  placeholder?: string
  testId?: string
}

export function DirectoryPicker({
  value,
  onChange,
  onKeyDown,
  start,
  placeholder,
  testId,
}: DirectoryPickerProps) {
  const [home, setHome] = useState('')
  const [root, setRoot] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [navLoading, setNavLoading] = useState(false)
  const [navError, setNavError] = useState<string | null>(null)
  const [homeError, setHomeError] = useState<string | null>(null)
  const [suggestionList, setSuggestionList] = useState<
    { query: string; items: Suggestion[] } | undefined
  >()
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState(-1)

  const fetchChildren = useCallback(async (dirPath: string): Promise<TreeNode[]> => {
    const r = await filesystemAPI.browse(dirPath)
    return r.directories.map((d) => ({ name: d.name, path: d.path }))
  }, [])
  const {
    treeRoot,
    setTreeRoot,
    expanded,
    setExpanded,
    loadingPaths,
    loadErrors,
    loadChildren,
    invalidate: invalidateTree,
  } = useDirectoryTree(fetchChildren)

  const homeRef = useRef('')
  const rootRef = useRef('')
  const navigation = useRef(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const pathAreaRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  homeRef.current = home
  rootRef.current = root

  const loadHome = useCallback(async () => {
    setHomeError(null)
    try {
      const r = await filesystemAPI.home()
      setHome(r.path)
      homeRef.current = r.path
    } catch (err) {
      setHomeError(messageOfOr(err, '无法读取该目录'))
    }
  }, [])

  useEffect(() => {
    void loadHome()
  }, [loadHome])

  const search = useMemo(
    () =>
      createDirectorySearch({
        listDir: async (dir) => {
          const r = await filesystemAPI.browse(dir)
          return r.directories.map((d) => ({ name: d.name, absolute: d.path }))
        },
        searchDir: async (dir, q, limit) => (await filesystemAPI.search(dir, q, limit)).items,
        home: () => homeRef.current,
        base: () => rootRef.current || start || homeRef.current,
      }),
    [start],
  )

  const navigate = useCallback(
    async (path: string, options?: { silent?: boolean }) => {
      const token = ++navigation.current
      setNavLoading(true)
      setNavError(null)
      setSelected(null)
      setSuggestionsOpen(false)
      setActiveSuggestion(-1)
      setRoot(path)
      rootRef.current = path
      invalidateTree()
      if (!options?.silent) onChange(displayPickerPath(path, path, homeRef.current))
      try {
        const r = await filesystemAPI.browse(path)
        if (!activeTreeNavigation(token, navigation.current)) return
        const children: TreeNode[] = r.directories.map((d) => ({ name: d.name, path: d.path }))
        const baseName = path.replace(/\/+$/, '').split('/').filter(Boolean).pop() ?? path
        setTreeRoot({ name: baseName || '/', path, children })
        setHomeError(null)
      } catch (err) {
        if (activeTreeNavigation(token, navigation.current))
          setNavError(messageOfOr(err, '无法读取该目录'))
      } finally {
        if (activeTreeNavigation(token, navigation.current)) setNavLoading(false)
      }
    },
    [onChange, invalidateTree, setTreeRoot],
  )

  useEffect(() => {
    const initial = start || home
    if (!initial || root) return
    void navigate(initial, { silent: true })
  }, [start, home, root, navigate])

  const typedInput = cleanPickerInput(value)
  const [debouncedTyped] = useDebouncedValue(typedInput, 200)
  useEffect(() => {
    const typed = debouncedTyped
    const current = displayPickerPath(rootRef.current, value, homeRef.current).replace(/\/+$/, '')
    if (!typed || typed === current) {
      setSuggestionList({ query: typed, items: [] })
      setSuggestionsOpen(false)
      return
    }
    let cancelled = false
    void (async () => {
      const items = await search(typed)
      if (cancelled) return
      const mapped: Suggestion[] = items
        .slice(0, 5)
        .map((absolute) => ({ absolute, type: 'directory' }))
      setSuggestionList({ query: typed, items: mapped })
      setSuggestionsOpen(true)
      setActiveSuggestion(-1)
    })()
    return () => {
      cancelled = true
    }
  }, [debouncedTyped, value, search])

  const currentItems = useMemo(
    () => currentPickerSuggestions(suggestionList, cleanPickerInput(value)),
    [suggestionList, value],
  )

  const toggle = useCallback(
    async (path: string) => {
      setExpanded((prev) => {
        const next = new Set(prev)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
      const node = findNode(treeRoot, path)
      if (node && node.children === undefined && !loadingPaths.has(path)) {
        await loadChildren(path)
      }
    },
    [treeRoot, loadingPaths, loadChildren, setExpanded],
  )

  const select = useCallback(
    (path: string) => {
      setSelected(path)
      onChange(path)
    },
    [onChange],
  )

  const chooseSuggestion = useCallback(
    (s: Suggestion) => {
      if (s.type === 'directory') void navigate(s.absolute)
    },
    [navigate],
  )

  const moveSuggestion = useCallback(
    (delta: -1 | 1) => {
      setSuggestionsOpen(true)
      setActiveSuggestion((cur) => nextSuggestionIndex(cur, delta, currentItems.length))
    },
    [currentItems.length],
  )

  const handleInputKey = (e: React.KeyboardEvent) => {
    if (isImeComposing(e)) return
    const action = comboboxKeyAction(e)
    if (action === 'next' || action === 'prev') {
      e.preventDefault()
      moveSuggestion(action === 'next' ? 1 : -1)
      return
    }
    if (action === 'commit') {
      if (suggestionsOpen && currentItems.length > 0) {
        const s = currentItems[activeSuggestion] ?? currentItems[0]
        if (s) {
          e.preventDefault()
          chooseSuggestion(s)
          return
        }
      }
      onKeyDown?.(e)
      return
    }
    if (action === 'dismiss') {
      if (suggestionsOpen) {
        e.preventDefault()
        setSuggestionsOpen(false)
        return
      }
      onKeyDown?.(e)
      return
    }
    onKeyDown?.(e)
  }

  useDismiss(pathAreaRef, { open: suggestionsOpen, onClose: () => setSuggestionsOpen(false) })

  return (
    <div
      className={container}
      ref={containerRef}
      data-testid={testId ? undefined : 'directory-picker'}
    >
      <div className={pathRow} ref={pathAreaRef}>
        <SyncedInput
          ref={inputRef}
          className={`${inputStyle} ${input}`}
          value={value}
          onChange={(v) => {
            onChange(v)
            setSelected(null)
            setSuggestionsOpen(true)
            setActiveSuggestion(-1)
          }}
          onKeyDown={handleInputKey}
          placeholder={placeholder ?? '/path/to/dir'}
          data-testid={testId ?? 'directory-picker-input'}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggestionsOpen}
          aria-controls="directory-picker-suggestions"
        />
        <div className={actions}>
          <button
            type="button"
            className={actionBtn}
            onClick={() => void (home ? navigate(home) : loadHome())}
            aria-label="home"
          >
            ~
          </button>
          <button
            type="button"
            className={actionBtn}
            onClick={() => void navigate(pickerRoot(root) || root)}
            aria-label="根目录"
          >
            /
          </button>
          <button
            type="button"
            className={actionBtn}
            onClick={() => void navigate(pickerParent(root))}
            aria-label="父目录"
          >
            ↑
          </button>
        </div>
        {suggestionsOpen && currentItems.length > 0 && (
          <div id="directory-picker-suggestions" role="listbox" className={suggestions}>
            {currentItems.map((s, i) => (
              <button
                key={s.absolute}
                type="button"
                role="option"
                aria-selected={i === activeSuggestion}
                data-active={i === activeSuggestion ? '' : undefined}
                className={suggestion}
                data-testid={`suggestion-${i}`}
                onMouseEnter={() => setActiveSuggestion(i)}
                onClick={() => chooseSuggestion(s)}
              >
                {displayPickerPath(s.absolute, value, home)}
                {s.type === 'directory' ? '/' : ''}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={browser}>
        {navLoading ? <div className={state}>加载中…</div> : null}
        {!navLoading && (navError || (homeError && !treeRoot)) ? (
          <div className={errorOverlay} data-testid="directory-picker-error">
            <LoadErrorNotice
              message={navError ?? homeError ?? ''}
              stacked
              onRetry={() => {
                if (homeError) void loadHome()
                else void navigate(root, { silent: true })
              }}
              testId="directory-picker-error-notice"
            />
          </div>
        ) : null}
        {!navLoading && !navError && treeRoot ? (
          <FileTree
            root={treeRoot}
            expanded={expanded}
            selected={selected}
            loadingPaths={loadingPaths}
            errorPaths={loadErrors}
            onRetryLoad={(p) => void loadChildren(p)}
            onToggle={toggle}
            onSelect={select}
          />
        ) : null}
      </div>
      <div className={selectionBar} data-testid="directory-picker-selection">
        {selected ?? (root ? displayPickerPath(root, value, home) : '')}
      </div>
    </div>
  )
}

export type { DirectoryPickerProps }
