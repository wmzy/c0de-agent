import { css } from '@linaria/core'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Dialog } from '@/components/Dialog.js'
import { FileTree, type TreeNode } from '@/components/FileTree.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import { findNode } from '@/components/tree-utils.js'
import { useDirectoryTree } from '@/components/useDirectoryTree.js'
import { useFileReference } from '@/contexts/ReferenceContext.js'
import { gitStatusQueryOptions } from '@/hooks/gitState.js'
import { useDebouncedValue } from '@/hooks/useDebouncedValue.js'
import { useProjects } from '@/hooks/useSession.js'
import { fileAPI } from '@/services/file.js'
import { filesSearchKey } from '@/services/filesystem.js'
import { btnDanger, btnSm, inputStyle } from '@/styles/tokens.js'
import type { FileEntry, FileSearchResult, GitStatusMap } from '@/types/index.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'
import { errorDetail, errorTitle, LoadError } from '@/views/_shared/errorState.js'

const panel = css`
  display: flex;
  flex-direction: column;
  height: 100%;
`

const headerBar = css`
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 8px 8px 0;
`

const searchInputFlex = css`
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 4px 8px;
  font-size: 13px;
  &:focus {
    outline: none;
    border-color: var(--haze-color-primary);
  }
`

const treeScroll = css`
  flex: 1;
  overflow: auto;
  padding: 4px 0;
`

const resultRow = css`
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 2px 8px;
  cursor: pointer;
  border: none;
  background: transparent;
  color: var(--haze-color-text);
  font-size: 12.5px;
  text-align: left;
  &:hover {
    background: var(--haze-color-bg-subtle);
  }
`

const ghostActionCss = `
  opacity: 0.65;
  background: transparent;
  border: none;
  border-radius: 3px;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  padding: 0;
  min-height: 32px;
  min-width: 32px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.1s, color 0.1s;
`

const searchMentionBtn = css`
  ${ghostActionCss}
  font-size: 11px;
  &:hover {
    color: var(--haze-color-primary);
  }
`

const searchDeleteBtn = css`
  ${ghostActionCss}
  font-size: 12px;
  &:hover {
    color: var(--haze-color-danger);
  }
`

const empty = css`
  padding: 12px 8px;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

const loading = css`
  padding: 12px 8px;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

const confirmText = css`
  font-size: 13px;
  line-height: 1.6;
  color: var(--haze-color-text);
  overflow-wrap: anywhere;
`

const confirmError = css`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
`

const resultList = css`
  display: flex;
  flex-direction: column;
  list-style: none;
`

const resultItem = css`
  display: flex;
  align-items: center;
  gap: 2px;
  &:hover [data-search-mention] {
    opacity: 1;
  }
  &:hover [data-search-delete] {
    opacity: 1;
  }
`

const hiddenToggle = css`
  flex-shrink: 0;
  min-height: 36px;
  min-width: 36px;
  padding: 0;
  font-size: 14px;
  line-height: 1;
  &[aria-pressed='true'] {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

const HIDDEN_DIR_NAMES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.worktrees',
  'node_modules',
  'bower_components',
  'dist',
  'dist-web',
  'dev-dist',
  'build',
  'out',
  'coverage',
  '.nyc_output',
  '.cache',
  '.parcel-cache',
  '.turbo',
  '.vite',
  '.yarn',
  '.next',
  '.nuxt',
  '.svelte-kit',
])

function filterHiddenDirs(node: TreeNode): TreeNode {
  if (!node.children) return node
  return {
    ...node,
    children: node.children
      .filter((c) => !(c.type !== 'file' && HIDDEN_DIR_NAMES.has(c.name)))
      .map(filterHiddenDirs),
  }
}

function entriesToNodes(entries: FileEntry[], parentPath: string): TreeNode[] {
  const prefix = parentPath === '.' ? '' : `${parentPath}/`
  return entries.map((e) => ({
    name: e.name,
    path: `${prefix}${e.name}`,
    type: e.type,
    ...(e.ignored ? { ignored: true } : {}),
    ...(e.type === 'directory' ? { children: undefined } : {}),
  }))
}

function removeNode(root: TreeNode, path: string): TreeNode {
  if (!root.children) return root
  return {
    ...root,
    children: root.children.filter((c) => c.path !== path).map((c) => removeNode(c, path)),
  }
}

function ancestorsOf(path: string): string[] {
  const parts = path.split('/').filter(Boolean)
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
}

export function FileBrowser({
  projectId,
  onPick,
  onDelete,
}: {
  projectId: string
  onPick: (path: string) => void
  onDelete?: (path: string) => void
}) {
  const { data: projects } = useProjects()
  const projectName = projects?.find((p) => p.id === projectId)?.name ?? projectId
  const fileRef = useFileReference()

  const fetchDirChildren = useCallback(
    async (dirPath: string): Promise<TreeNode[]> => {
      const entries = await fileAPI.list(dirPath, projectId)
      return entriesToNodes(entries, dirPath)
    },
    [projectId],
  )
  const {
    treeRoot,
    setTreeRoot,
    expanded,
    setExpanded,
    loadingPaths,
    loadErrors,
    loadChildren,
    invalidate: invalidateTree,
    guard: treeGuard,
  } = useDirectoryTree(fetchDirChildren)
  const [rootError, setRootError] = useState<string | null>(null)
  const [rootReload, setRootReload] = useState(0)
  const [query, setQuery] = useState('')
  const [searchDebounced, setSearchDebounced] = useDebouncedValue(query, 300)
  const [showHidden, setShowHidden] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const visibleRoot = useMemo(
    () => (treeRoot && !showHidden ? filterHiddenDirs(treeRoot) : treeRoot),
    [treeRoot, showHidden],
  )

  const isSearch = searchDebounced.length >= 1
  const searchQ = useQuery({
    queryKey: filesSearchKey(searchDebounced, projectId),
    queryFn: () => fileAPI.search(searchDebounced, projectId),
    enabled: isSearch,
  })
  const refetchSearch = searchQ.refetch

  const gitStatusQ = useQuery(gitStatusQueryOptions(projectId))
  const gitStatusMap: GitStatusMap | undefined = gitStatusQ.data

  // biome-ignore lint/correctness/useExhaustiveDependencies: rootReload 是重试令牌（自增重跑加载，effect 体不读它）；invalidateTree 随 guard 实例稳定
  useEffect(() => {
    let cancelled = false
    invalidateTree()
    setRootError(null)
    setQuery('')
    setSearchDebounced('')
    setPendingDelete(null)
    setDeleteError(null)
    fileAPI
      .list('.', projectId)
      .then((entries) => {
        if (cancelled) return
        setTreeRoot({
          name: projectName,
          path: '.',
          type: 'directory',
          children: entriesToNodes(entries, '.'),
        })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setRootError(messageOf(err))
      })
    return () => {
      cancelled = true
    }
  }, [projectId, projectName, rootReload, invalidateTree])

  const handleToggle = useCallback(
    async (dirPath: string) => {
      if (expanded.has(dirPath)) {
        setExpanded((prev) => {
          const next = new Set(prev)
          next.delete(dirPath)
          return next
        })
        return
      }
      const needLoad = treeRoot ? findNode(treeRoot, dirPath)?.children === undefined : false
      if (needLoad) {
        const gen = treeGuard.token()
        await loadChildren(dirPath)
        if (treeGuard.stale(gen)) return
      }
      setExpanded((prev) => new Set(prev).add(dirPath))
    },
    [expanded, treeRoot, loadChildren, treeGuard.token, treeGuard.stale, setExpanded],
  )

  const handleSelect = useCallback(
    (path: string) => {
      onPick(path)
    },
    [onPick],
  )

  const retryLoad = useCallback(
    (path: string) => {
      void loadChildren(path)
    },
    [loadChildren],
  )

  const requestDelete = useCallback((path: string) => {
    setDeleteError(null)
    setPendingDelete(path)
  }, [])

  const closeDeleteDialog = useCallback(() => {
    if (deleting) return
    setPendingDelete(null)
    setDeleteError(null)
  }, [deleting])

  const confirmDelete = useCallback(async () => {
    const path = pendingDelete
    if (!path) return
    setDeleting(true)
    setDeleteError(null)
    try {
      const gen = treeGuard.token()
      await fileAPI.delete(path, projectId)
      if (treeGuard.stale(gen)) return
      setTreeRoot((prev) => (prev ? removeNode(prev, path) : prev))
      onDelete?.(path)
      if (isSearch) refetchSearch()
      gitStatusQ.refetch()
      setPendingDelete(null)
    } catch (err) {
      setDeleteError(messageOfOr(err, '删除失败，请重试。'))
    } finally {
      setDeleting(false)
    }
  }, [
    pendingDelete,
    projectId,
    onDelete,
    isSearch,
    refetchSearch,
    gitStatusQ,
    treeGuard.token,
    treeGuard.stale,
    setTreeRoot,
  ])

  const searchEntries: FileSearchResult[] = isSearch ? (searchQ.data ?? []) : []

  const handleReveal = useCallback(
    async (dirPath: string) => {
      setQuery('')
      const chain = ancestorsOf(dirPath)
      setExpanded((prev) => {
        const next = new Set(prev)
        for (const p of chain) next.add(p)
        next.add(dirPath)
        return next
      })
      for (const dir of [...chain, dirPath]) {
        if (treeRoot && findNode(treeRoot, dir)?.children === undefined) {
          const gen = treeGuard.token()
          await loadChildren(dir)
          if (treeGuard.stale(gen)) return
        }
      }
    },
    [treeRoot, loadChildren, treeGuard.token, treeGuard.stale, setExpanded],
  )

  return (
    <div className={panel}>
      <div className={headerBar}>
        <SyncedInput
          className={`${inputStyle} ${searchInputFlex}`}
          placeholder="搜索文件…"
          aria-label="搜索文件"
          value={query}
          onChange={(v) => setQuery(v)}
          data-testid="file-search"
        />
        <button
          type="button"
          className={hiddenToggle}
          aria-pressed={showHidden}
          aria-label="显示隐藏目录"
          title={
            showHidden
              ? '隐藏 node_modules、构建产物等目录'
              : '显示 node_modules、构建产物等隐藏目录'
          }
          data-testid="toggle-hidden-dirs"
          onClick={() => setShowHidden((v) => !v)}
        >
          {showHidden ? '🙈' : '👁'}
        </button>
      </div>
      <div className={treeScroll}>
        {isSearch ? (
          searchQ.isLoading ? (
            <div className={loading}>搜索中…</div>
          ) : searchQ.isError ? (
            <LoadError
              title="搜索失败"
              detail={messageOfOr(searchQ.error, '无法完成搜索，请稍后重试。')}
              onRetry={() => void refetchSearch()}
              retryTestId="file-search-retry"
              testId="file-search-error"
            />
          ) : searchEntries.length === 0 ? (
            <div className={empty}>无匹配文件</div>
          ) : (
            <ul className={resultList} aria-label="搜索结果">
              {searchEntries.map((e) => (
                <li key={e.path} className={resultItem}>
                  <button
                    type="button"
                    className={resultRow}
                    data-testid={`file-${e.path}`}
                    title={e.type === 'directory' ? '在文件树中定位该目录' : undefined}
                    aria-label={e.type === 'directory' ? `定位目录 ${e.path}` : undefined}
                    onClick={() => (e.type === 'directory' ? handleReveal(e.path) : onPick(e.path))}
                  >
                    <span>{e.type === 'directory' ? '📁' : '📄'}</span>
                    <span>{e.path}</span>
                  </button>
                  {fileRef && (
                    <button
                      type="button"
                      className={searchMentionBtn}
                      data-search-mention
                      data-testid={`search-mention-${e.path}`}
                      aria-label={`引用 ${e.path} 到输入框`}
                      onClick={() => fileRef.insertFileReference(e.path)}
                    >
                      @
                    </button>
                  )}
                  <button
                    type="button"
                    className={searchDeleteBtn}
                    data-search-delete
                    data-testid={`search-delete-${e.path}`}
                    aria-label={`删除 ${e.path}`}
                    onClick={() => requestDelete(e.path)}
                  >
                    🗑
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : rootError !== null ? (
          <LoadError
            title="文件加载失败"
            detail={rootError || '无法读取项目文件。'}
            onRetry={() => setRootReload((n) => n + 1)}
            retryTestId="file-tree-retry"
            testId="file-tree-error"
          />
        ) : !treeRoot ? (
          <div className={loading}>加载中…</div>
        ) : (
          <FileTree
            root={visibleRoot}
            expanded={expanded}
            selected={null}
            loadingPaths={loadingPaths}
            errorPaths={loadErrors}
            onRetryLoad={retryLoad}
            onToggle={handleToggle}
            onSelect={handleSelect}
            directoryClickMode="toggle"
            onMention={fileRef?.insertFileReference}
            onDelete={requestDelete}
            gitStatusMap={gitStatusMap}
            label="项目文件树"
            hideRoot
          />
        )}
      </div>
      <Dialog
        open={pendingDelete !== null}
        onClose={closeDeleteDialog}
        closeDisabled={deleting}
        title="删除文件"
        testId="file-delete-dialog"
        width="420px"
        footer={
          <>
            <button
              type="button"
              className={btnSm}
              data-testid="file-delete-cancel"
              disabled={deleting}
              onClick={closeDeleteDialog}
            >
              取消
            </button>
            <button
              type="button"
              className={`${btnSm} ${btnDanger}`}
              data-testid="file-delete-confirm"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {deleting ? '删除中…' : '删除'}
            </button>
          </>
        }
      >
        <p className={confirmText}>
          {`确定删除「${pendingDelete ?? ''}」？文件将移入系统回收站，可从回收站恢复。`}
        </p>
        {deleteError ? (
          <div className={confirmError} role="alert" data-testid="file-delete-error">
            <span className={errorTitle}>删除失败</span>
            <span className={errorDetail}>{deleteError}</span>
          </div>
        ) : null}
      </Dialog>
    </div>
  )
}
