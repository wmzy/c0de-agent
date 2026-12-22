import { css } from '@linaria/core'
import { GIT_STATUS_PRIORITY, type GitStatusCode } from '@shared/types/git.js'
import type { KeyboardEvent } from 'react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { findNode } from '@/components/tree-utils.js'

export type TreeNode = {
  name: string
  path: string
  type?: 'file' | 'directory'
  children?: TreeNode[]
  ignored?: boolean
}

type FileTreeProps = {
  root: TreeNode | null
  expanded: Set<string>
  selected: string | null
  loadingPaths: Set<string>
  errorPaths?: Map<string, string>
  onRetryLoad?: (path: string) => void
  onToggle: (path: string) => void
  onSelect: (path: string) => void
  directoryClickMode?: 'select' | 'toggle'
  onMention?: (path: string) => void
  onDelete?: (path: string) => void
  gitStatusMap?: Record<string, GitStatusCode>
  label?: string
  hideRoot?: boolean
}

const tree = css`
  font-size: 12.5px;
  user-select: none;
`

const row = css`
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 36px;
  padding: 2px 8px;
  cursor: pointer;
  border-radius: 4px;
  &:hover {
    background: var(--haze-color-bg-subtle);
  }
  /* hover 时增强 @/删除 按钮（常驻低对比度，hover 提升到全亮） */
  &:hover [data-mention-btn] {
    opacity: 1;
  }
  &:hover [data-delete-btn] {
    opacity: 1;
  }
`

const selectedRow = css`
  background: var(--haze-color-bg-subtle);
  font-weight: 600;
`

const toggleBase = css`
  width: 24px;
  flex-shrink: 0;
  text-align: center;
  background: transparent;
  border: none;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  padding: 0;
  font-size: 10px;
  min-height: 32px;
  min-width: auto;
`

const toggle = toggleBase

const toggleBtn = toggleBase

const rowBtn = css`
  flex: 1;
  padding: 0;
  /* 覆盖全局按钮 44px 最小尺寸：与 36px 行高匹配 */
  min-height: 32px;
  min-width: auto;
`

const childList = css`
  padding-left: 10px;
  border-left: 1px solid var(--haze-color-border);
  margin-left: 6px;
`

const hint = css`
  padding: 3px 8px 3px 24px;
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

const loadErrorRow = css`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px 3px 24px;
  font-size: 12px;
  color: var(--c0de-danger-on-surface, var(--haze-color-danger));
`

const loadErrorText = css`
  /* 后端 message 常含长路径，窄侧栏下必须能断行而不是撑出横向滚动 */
  overflow-wrap: anywhere;
`

const loadRetryBtn = css`
  flex-shrink: 0;
  padding: 1px 8px;
  font-size: 11px;
  border: 1px solid var(--haze-color-border);
  border-radius: 3px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  cursor: pointer;
  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

const mentionBtn = css`
  margin-left: auto;
  /* 常驻低对比度（非 hover 也可发现/触屏可达），hover 增强到全亮 */
  opacity: 0.65;
  background: transparent;
  border: none;
  border-radius: 3px;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  font-size: 11px;
  padding: 0;
  min-height: 32px;
  min-width: 32px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.1s, color 0.1s;
  &:hover {
    color: var(--haze-color-primary);
  }
`

const deleteBtn = css`
  opacity: 0.65;
  background: transparent;
  border: none;
  border-radius: 3px;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  font-size: 12px;
  padding: 0;
  min-height: 32px;
  min-width: 32px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.1s, color 0.1s;
  &:hover {
    color: var(--haze-color-danger);
  }
`

const gitModified = css`
  color: var(--haze-color-warning);
  box-shadow: inset 2px 0 0 var(--haze-color-warning);
`
const gitStaged = css`
  color: var(--haze-color-success);
  box-shadow: inset 2px 0 0 var(--haze-color-success);
`
const gitUntracked = css`
  color: var(--haze-color-primary);
  box-shadow: inset 2px 0 0 var(--haze-color-primary);
`
const gitConflict = css`
  color: var(--haze-color-danger);
  box-shadow: inset 2px 0 0 var(--haze-color-danger);
`
const gitDeleted = css`
  color: var(--haze-color-text-secondary);
  box-shadow: inset 2px 0 0 var(--haze-color-text-secondary);
  text-decoration: line-through;
`
const gitIgnored = css`
  color: var(--haze-color-text-secondary);
`

function gitClass(code: GitStatusCode): string {
  switch (code) {
    case 'modified':
      return gitModified
    case 'staged':
      return gitStaged
    case 'untracked':
      return gitUntracked
    case 'conflict':
      return gitConflict
    case 'deleted':
      return gitDeleted
    case 'ignored':
      return gitIgnored
  }
}

function resolveGitStatus(
  path: string,
  isFile: boolean,
  map: Record<string, GitStatusCode> | undefined,
): GitStatusCode | undefined {
  if (!map) return undefined
  if (isFile) return map[path]
  const prefix = path === '.' ? '' : `${path}/`
  let best: GitStatusCode | undefined
  let bestPrio = -1
  for (const [p, code] of Object.entries(map)) {
    if (prefix === '' ? true : p.startsWith(prefix)) {
      if (GIT_STATUS_PRIORITY[code] > bestPrio) {
        best = code
        bestPrio = GIT_STATUS_PRIORITY[code]
      }
    }
  }
  return best
}

export function FileTree(props: FileTreeProps) {
  if (!props.root) return null
  return <FileTreeInner {...props} root={props.root} />
}

function FileTreeInner({
  root,
  expanded,
  selected,
  loadingPaths,
  errorPaths,
  onRetryLoad,
  onToggle,
  onSelect,
  directoryClickMode = 'select',
  onMention,
  onDelete,
  gitStatusMap,
  label = '文件树',
  hideRoot,
}: FileTreeProps & { root: TreeNode }) {
  const treeRef = useRef<HTMLDivElement>(null)
  const [focusedPath, setFocusedPath] = useState<string | null>(null)

  const visiblePaths = useMemo(
    () => collectVisiblePaths(root, expanded, hideRoot === true),
    [root, expanded, hideRoot],
  )

  const effectiveFocusedPath =
    visiblePaths.length === 0
      ? null
      : focusedPath && visiblePaths.includes(focusedPath)
        ? focusedPath
        : ((selected && visiblePaths.includes(selected) ? selected : visiblePaths[0]) ?? null)

  useEffect(() => {
    if (!effectiveFocusedPath) return
    const tree = treeRef.current
    if (!tree?.contains(document.activeElement)) return
    const el = tree.querySelector<HTMLElement>(
      `[role="treeitem"][data-path="${cssEscape(effectiveFocusedPath)}"]`,
    )
    if (el && el.getAttribute('data-focused') === 'true') el.focus()
  }, [effectiveFocusedPath])

  const moveFocus = useCallback(
    (delta: number) => {
      if (visiblePaths.length === 0) return
      const idx = effectiveFocusedPath ? visiblePaths.indexOf(effectiveFocusedPath) : -1
      const next = idx === -1 ? (delta > 0 ? 0 : visiblePaths.length - 1) : idx + delta
      const target = visiblePaths[Math.max(0, Math.min(visiblePaths.length - 1, next))]
      if (target) setFocusedPath(target)
    },
    [visiblePaths, effectiveFocusedPath],
  )

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault()
          moveFocus(1)
          break
        case 'ArrowUp':
          e.preventDefault()
          moveFocus(-1)
          break
        case 'Home':
          e.preventDefault()
          setFocusedPath(visiblePaths[0] ?? null)
          break
        case 'End':
          e.preventDefault()
          setFocusedPath(visiblePaths[visiblePaths.length - 1] ?? null)
          break
        case 'ArrowRight': {
          if (!effectiveFocusedPath) return
          const node = findNode(root, effectiveFocusedPath)
          if (!node || node.type === 'file') return
          e.preventDefault()
          if (!expanded.has(effectiveFocusedPath)) {
            onToggle(effectiveFocusedPath)
          } else {
            const firstChild = node.children?.[0]?.path
            if (firstChild) setFocusedPath(firstChild)
          }
          break
        }
        case 'ArrowLeft': {
          if (!effectiveFocusedPath) return
          const node = findNode(root, effectiveFocusedPath)
          if (!node) return
          e.preventDefault()
          if (node.type !== 'file' && expanded.has(effectiveFocusedPath)) {
            onToggle(effectiveFocusedPath)
            return
          }
          const parentPath = parentOf(effectiveFocusedPath)
          if (parentPath) setFocusedPath(parentPath)
          break
        }
        case 'Enter':
        case ' ': {
          if ((e.target as HTMLElement).getAttribute?.('role') !== 'treeitem') return
          if (!effectiveFocusedPath) return
          const node = findNode(root, effectiveFocusedPath)
          if (!node) return
          e.preventDefault()
          if (node.type === 'file' || directoryClickMode !== 'toggle')
            onSelect(effectiveFocusedPath)
          else onToggle(effectiveFocusedPath)
          break
        }
      }
    },
    [
      visiblePaths,
      effectiveFocusedPath,
      expanded,
      onToggle,
      onSelect,
      directoryClickMode,
      root,
      moveFocus,
    ],
  )

  if (!root) return null
  const topLevel = hideRoot && root.children ? root.children : [root]
  return (
    <div
      ref={treeRef}
      className={tree}
      role="tree"
      aria-label={label}
      data-testid="file-tree"
      onKeyDown={handleKeyDown}
      onFocus={(e) => {
        const item = (e.target as Element).closest?.('[role="treeitem"]') as HTMLElement | null
        const path = item?.dataset.path
        if (path && path !== effectiveFocusedPath) setFocusedPath(path)
      }}
    >
      {topLevel.map((node) => (
        <TreeNode
          key={node.path}
          node={node}
          depth={0}
          expanded={expanded}
          selected={selected}
          focusedPath={effectiveFocusedPath}
          loadingPaths={loadingPaths}
          errorPaths={errorPaths}
          onRetryLoad={onRetryLoad}
          onToggle={onToggle}
          onSelect={onSelect}
          directoryClickMode={directoryClickMode}
          onMention={onMention}
          onDelete={onDelete}
          gitStatusMap={gitStatusMap}
        />
      ))}
    </div>
  )
}

function collectVisiblePaths(root: TreeNode, expanded: Set<string>, hideRoot: boolean): string[] {
  const topLevel = hideRoot && root.children ? root.children : [root]
  const out: string[] = []
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      out.push(n.path)
      if (n.type !== 'file' && expanded.has(n.path) && n.children) walk(n.children)
    }
  }
  walk(topLevel)
  return out
}

function parentOf(path: string): string | null {
  const i = path.lastIndexOf('/')
  if (i <= 0) return null
  return path.slice(0, i)
}

function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

type TreeNodeProps = {
  node: TreeNode
  depth: number
  expanded: Set<string>
  selected: string | null
  focusedPath: string | null
  loadingPaths: Set<string>
  errorPaths?: Map<string, string>
  onRetryLoad?: (path: string) => void
  onToggle: (path: string) => void
  onSelect: (path: string) => void
  directoryClickMode: 'select' | 'toggle'
  onMention?: (path: string) => void
  onDelete?: (path: string) => void
  gitStatusMap?: Record<string, GitStatusCode>
}

const TreeNode = memo(function TreeNode({
  node,
  depth,
  expanded,
  selected,
  focusedPath,
  loadingPaths,
  errorPaths,
  onRetryLoad,
  onToggle,
  onSelect,
  directoryClickMode,
  onMention,
  onDelete,
  gitStatusMap,
}: TreeNodeProps) {
  const isFile = node.type === 'file'
  const isExpanded = expanded.has(node.path)
  const isLoading = loadingPaths.has(node.path)
  const loadError = errorPaths?.get(node.path)
  const isSelected = selected === node.path
  const isFocused = focusedPath === node.path
  const hasChildren = node.children !== undefined
  const gitCode = resolveGitStatus(node.path, isFile, gitStatusMap)
  return (
    <div
      role="treeitem"
      aria-expanded={isFile ? undefined : isExpanded}
      aria-level={depth + 1}
      aria-selected={isSelected}
      data-path={node.path}
      data-focused={isFocused ? 'true' : undefined}
      tabIndex={isFocused ? 0 : -1}
    >
      <div
        className={`${row} ${isSelected ? selectedRow : ''} ${gitCode ? gitClass(gitCode) : ''} ${node.ignored ? gitIgnored : ''}`}
        data-git-status={gitCode ?? undefined}
        data-ignored={node.ignored ? '' : undefined}
      >
        {isFile ? (
          <span className={toggle} aria-hidden="true" />
        ) : (
          <button
            type="button"
            className={toggleBtn}
            onClick={() => onToggle(node.path)}
            aria-label={isExpanded ? '折叠' : '展开'}
            data-testid={`toggle-${node.path}`}
          >
            {hasChildren ? (isExpanded ? '▼' : '▶') : ''}
          </button>
        )}
        <button
          type="button"
          className={`${row} ${rowBtn}`}
          onClick={() =>
            isFile
              ? onSelect(node.path)
              : directoryClickMode === 'toggle'
                ? onToggle(node.path)
                : onSelect(node.path)
          }
          data-testid={`node-${node.path}`}
          data-selected={isSelected ? '' : undefined}
        >
          <span>{isFile ? '📄' : isExpanded ? '📂' : '📁'}</span>
          <span>{node.name}</span>
        </button>
        {onMention && (
          <button
            type="button"
            className={mentionBtn}
            data-mention-btn
            data-testid={`mention-${node.path}`}
            aria-label={`引用 ${node.name} 到输入框`}
            onClick={(e) => {
              e.stopPropagation()
              onMention(node.path)
            }}
          >
            @
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            className={deleteBtn}
            data-delete-btn
            data-testid={`delete-${node.path}`}
            aria-label={`删除 ${node.name}`}
            onClick={(e) => {
              e.stopPropagation()
              onDelete(node.path)
            }}
          >
            🗑
          </button>
        )}
      </div>
      {!isFile && isExpanded && (
        // biome-ignore lint/a11y/useSemanticElements: role="group" 是 ARIA tree 的层级容器（treeitem 靠它确定归属），fieldset 会变成表单分组
        <div className={childList} role="group">
          {hasChildren && node.children && node.children.length > 0 ? (
            node.children.map((c) => (
              <TreeNode
                key={c.path}
                node={c}
                depth={depth + 1}
                expanded={expanded}
                selected={selected}
                focusedPath={focusedPath}
                loadingPaths={loadingPaths}
                errorPaths={errorPaths}
                onRetryLoad={onRetryLoad}
                onToggle={onToggle}
                onSelect={onSelect}
                directoryClickMode={directoryClickMode}
                onMention={onMention}
                onDelete={onDelete}
                gitStatusMap={gitStatusMap}
              />
            ))
          ) : isLoading ? (
            <div className={hint}>加载中…</div>
          ) : loadError !== undefined ? (
            <div className={loadErrorRow} data-testid={`load-error-${node.path}`}>
              <span className={loadErrorText}>{`加载失败：${loadError}`}</span>
              {onRetryLoad && (
                <button
                  type="button"
                  className={loadRetryBtn}
                  data-testid={`load-retry-${node.path}`}
                  onClick={() => onRetryLoad(node.path)}
                >
                  重试
                </button>
              )}
            </div>
          ) : (
            <div className={hint}>（空）</div>
          )}
        </div>
      )}
    </div>
  )
})

export type { FileTreeProps }
