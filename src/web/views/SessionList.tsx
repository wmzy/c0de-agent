import { css } from '@linaria/core'
import { useQueryClient } from '@tanstack/react-query'
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react'
import { BranchTree } from '@/components/BranchTree.js'
import { Dialog } from '@/components/Dialog.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import { clearSessionDraft } from '@/composer/draft.js'
import {
  invalidateSessionLists,
  useDeleteSession,
  useProjects,
  useSessionTree,
} from '@/hooks/useSession.js'
import { useSessionContentSearch } from '@/hooks/useSessionContentSearch.js'
import { sessionAPI } from '@/services/session.js'
import { ellipsisCss } from '@/styles/shared.js'
import type { Project, SessionTreeNode } from '@/types/index.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'
import { empty, errorBar, noticeBar, searchInput } from '@/views/_shared/recycleStyles.js'
import { RecycleBin } from '@/views/RecycleBin.js'

const panel = css`
  display: flex;
  flex-direction: column;
  height: 100%;
`

const header = css`
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid var(--haze-color-border);
`

const headerTitle = css`
  margin: 0;
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
`

const cliHint = css`
  margin-top: auto;
  padding: 8px 12px;
  border-top: 1px solid var(--haze-color-border);
  color: var(--haze-color-text-secondary);
  font-size: 12px;
`

const addBtn = css`
  flex-shrink: 0;
  min-height: auto;
  min-width: auto;
  padding: 4px 8px;
  font-size: 13px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

const importPermDesc = css`
  font-size: 13px;
  line-height: 1.6;
  color: var(--haze-color-text);
`

const deleteDesc = css`
  font-size: 13px;
  line-height: 1.6;
  color: var(--haze-color-text);
`

const importPermRow = css`
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--haze-color-text);
  cursor: pointer;
`

const importPermHint = css`
  margin-top: 8px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const recycleBtn = css`
  flex-shrink: 0;
  min-height: auto;
  min-width: auto;
  padding: 4px 8px;
  font-size: 12px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  &[aria-pressed='true'] {
    color: var(--haze-color-primary);
    border-color: var(--haze-color-primary);
  }
`

const matchSection = css`
  padding: 4px 12px 8px;
  border-top: 1px solid var(--haze-color-border);
`

const matchHeader = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
  padding: 4px 0;
`

const matchRow = css`
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: auto;
  padding: 5px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--haze-color-text);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  &:hover {
    background: var(--haze-color-bg-subtle);
  }
`

const matchIcon = css`
  flex-shrink: 0;
  font-size: 12px;
`

const matchTitle = css`
  ${ellipsisCss}
`

function filterTree(tree: SessionTreeNode[], projectId: string): SessionTreeNode[] {
  return tree.filter((node) => node.session.projectId === projectId)
}

function findNode(nodes: SessionTreeNode[], id: string): SessionTreeNode | null {
  for (const node of nodes) {
    if (node.session.id === id) return node
    const found = findNode(node.children ?? [], id)
    if (found) return found
  }
  return null
}

function countDescendants(node: SessionTreeNode): number {
  let n = 0
  for (const child of node.children ?? []) {
    n += 1 + countDescendants(child)
  }
  return n
}

function searchTree(nodes: SessionTreeNode[], q: string): SessionTreeNode[] {
  const needle = q.trim().toLowerCase()
  if (!needle) return nodes
  const out: SessionTreeNode[] = []
  for (const node of nodes) {
    const selfHit = node.session.title.toLowerCase().includes(needle)
    const children = searchTree(node.children ?? [], q)
    if (selfHit) {
      out.push({ ...node, children: node.children ?? [] })
    } else if (children.length > 0) {
      out.push({ ...node, children })
    }
  }
  return out
}

export function SessionList({
  projectId,
  activeId,
  onSelect,
  onNewSession,
  onDeleted,
}: {
  projectId: string
  activeId: string | null
  onSelect: (id: string) => void
  onNewSession: () => void
  onDeleted?: (id: string) => void
}) {
  const {
    data: tree,
    isLoading,
    isError,
    error: treeError,
    refetch: refetchTree,
  } = useSessionTree()
  const treeErrorMessage = treeError ? messageOf(treeError) : null
  const del = useDeleteSession()
  const qc = useQueryClient()

  const handleRename = async (id: string, title: string): Promise<boolean> => {
    setRenameError(null)
    try {
      await sessionAPI.rename(id, title)
      void invalidateSessionLists(qc)
      return true
    } catch (err) {
      setRenameError(messageOfOr(err, '重命名失败'))
      return false
    }
  }
  const [showRecycle, setShowRecycle] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{
    id: string
    title: string
    branches: number
  } | null>(null)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importNotice, setImportNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const {
    search,
    setSearch,
    reset: resetContentSearch,
    results: contentMatches,
    pending: contentPending,
    error: contentError,
    errorMessage: contentErrorMessage,
    refetch: refetchContent,
  } = useSessionContentSearch(projectId)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const visibleTree = useMemo(
    () => (tree ? searchTree(filterTree(tree, projectId), search) : []),
    [tree, projectId, search],
  )

  const unboundCliRoots = useMemo(
    () =>
      searchTree(
        (tree ?? []).filter((n) => n.session.projectId == null && n.session.source === 'cli'),
        search,
      ),
    [tree, search],
  )

  const searching = search.trim().length >= 1
  const visibleIds = useMemo(() => {
    const ids = new Set<string>()
    const walk = (nodes: SessionTreeNode[]): void => {
      for (const n of nodes) {
        ids.add(n.session.id)
        walk(n.children ?? [])
      }
    }
    walk(visibleTree)
    return ids
  }, [visibleTree])
  const extraMatches = useMemo(
    () =>
      (contentMatches ?? []).filter(
        (r) => r.matchedBy === 'content' && !visibleIds.has(r.session.id),
      ),
    [contentMatches, visibleIds],
  )

  const handleDelete = (id: string) => {
    if (del.isPending) return
    setDeleteError(null)
    const node = findNode(tree ?? [], id)
    setPendingDelete({
      id,
      title: node?.session.title ?? '',
      branches: node ? countDescendants(node) : 0,
    })
  }

  const confirmDelete = () => {
    const target = pendingDelete
    if (!target) return
    if (del.isPending) return
    del.mutate(target.id, {
      onSuccess: () => {
        clearSessionDraft(target.id)
        setPendingDelete(null)
        onDeleted?.(target.id)
      },
      onError: (e: unknown) => {
        setDeleteError(messageOf(e))
      },
    })
  }

  const [importChoice, setImportChoice] = useState<{
    data: unknown
    original: Project
    importPermissions: boolean
  } | null>(null)
  const [permPrompt, setPermPrompt] = useState<{
    data: unknown
    original: Project | undefined
    detail: string
  } | null>(null)
  const [migratePermissions, setMigratePermissions] = useState(false)
  const { data: projects, isError: projectsQueryFailed, error: projectsErr } = useProjects()
  const projectsErrMessage = projectsErr ? messageOf(projectsErr) : null

  const firstProjectRef = useRef(projectId)
  useEffect(() => {
    if (firstProjectRef.current === projectId) return
    firstProjectRef.current = projectId
    resetContentSearch()
    setDeleteError(null)
    setRenameError(null)
    setImportError(null)
    setImportNotice(null)
    setShowRecycle(false)
    setPendingDelete(null)
    setPermPrompt(null)
    setImportChoice(null)
    setMigratePermissions(false)
  }, [projectId, resetContentSearch])

  const doImport = async (data: unknown, targetId: string, importPermissions: boolean) => {
    setImporting(true)
    try {
      const result = await sessionAPI.importSession(data, targetId, { importPermissions })
      await invalidateSessionLists(qc)
      const target = projects?.find((p) => p.id === targetId)
      const notes: string[] = []
      if (result.flattened)
        notes.push('注意：该会话原属分支树，导入后层级关系已丢失，将作为独立根会话导入。')
      notes.push(`该会话的工具将在 ${target?.worktree ?? '目标项目的目录'} 执行。`)
      if (!result.permissionsMigrated) notes.push('权限态（自动授权/始终允许）未随迁。')
      setImportNotice(`已导入到项目「${target?.name ?? '未命名项目'}」：${notes.join(' ')}`)
      onSelect(result.sessionId)
    } catch (err) {
      setImportError(messageOf(err))
    } finally {
      setImporting(false)
    }
  }

  const continueImport = async (
    data: unknown,
    original: Project | undefined,
    importPermissions: boolean,
  ) => {
    if (original && original.id !== projectId) {
      setImportChoice({ data, original, importPermissions })
      return
    }
    await doImport(data, projectId, importPermissions)
  }

  const detectExportPermissions = (data: unknown): { auto: boolean; allowCount: number } => {
    const meta = (data as { session?: { metadata?: Record<string, unknown> } } | null)?.session
      ?.metadata
    const alwaysAllow = Array.isArray(meta?.alwaysAllow) ? meta.alwaysAllow : []
    return { auto: meta?.permissionMode === 'auto', allowCount: alwaysAllow.length }
  }

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setImportError(null)
    setImportNotice(null)
    try {
      const data = JSON.parse(await file.text()) as {
        session?: { projectId?: unknown; worktreePath?: unknown } | null
      } | null
      const exportedProjectId =
        typeof data?.session?.projectId === 'string' ? data.session.projectId : ''
      const exportedWorktree =
        typeof data?.session?.worktreePath === 'string' && data.session.worktreePath
          ? data.session.worktreePath
          : ''
      const original = (projects ?? []).find(
        (p) =>
          (exportedProjectId && p.id === exportedProjectId) ||
          (exportedWorktree && p.worktree === exportedWorktree),
      )
      if ((exportedProjectId || exportedWorktree) && projectsQueryFailed && !projects) {
        setImportError(
          `无法读取项目列表（${projectsErrMessage ?? '未知原因'}），无法判断该会话导出自哪个项目，已中止导入；请稍后重试。`,
        )
        return
      }
      const perms = detectExportPermissions(data)
      if (perms.auto || perms.allowCount > 0) {
        const detail = [
          perms.auto ? '自动授权模式（auto）' : null,
          perms.allowCount > 0 ? `始终允许工具白名单（${perms.allowCount} 个）` : null,
        ]
          .filter(Boolean)
          .join('、')
        setMigratePermissions(false)
        setPermPrompt({ data, original, detail })
        return
      }
      await continueImport(data, original, false)
    } catch (err) {
      setImportError(messageOf(err))
    }
  }

  return (
    <nav className={panel} aria-label="会话">
      <div className={header}>
        <h1 className={headerTitle}>会话</h1>
        <button
          type="button"
          className={recycleBtn}
          aria-pressed={showRecycle}
          onClick={() => {
            setShowRecycle((v) => !v)
            setDeleteError(null)
          }}
          data-testid="recycle-toggle"
        >
          回收站
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => void handleImportFile(e)}
          data-testid="session-import-input"
        />
        <button
          type="button"
          className={addBtn}
          onClick={() => fileInputRef.current?.click()}
          disabled={importing}
          title="导入之前导出的会话 JSON（.c0de-session.json）"
          data-testid="session-import"
        >
          {importing ? '导入中…' : '导入'}
        </button>
        <button type="button" className={addBtn} onClick={onNewSession} data-testid="new-session">
          + 新建
        </button>
      </div>
      {renameError && (
        <div className={errorBar} data-testid="rename-error">
          重命名失败：{renameError}
        </div>
      )}
      {importError && (
        <div className={errorBar} role="alert" data-testid="import-error">
          导入失败：{importError}
        </div>
      )}
      {importNotice && (
        <div className={noticeBar} data-testid="import-notice">
          {importNotice}
        </div>
      )}
      {!showRecycle && (
        <SyncedInput
          className={searchInput}
          type="search"
          placeholder="搜索会话标题或消息内容…"
          aria-label="搜索会话标题或消息内容"
          value={search}
          onChange={(v) => setSearch(v)}
          data-testid="session-search"
        />
      )}
      {isLoading && !showRecycle ? <div className={empty}>加载中…</div> : null}
      {isError && !showRecycle ? (
        <div>
          <div className={errorBar} data-testid="sessions-load-error" role="alert">
            会话列表加载失败
            {treeErrorMessage ? `：${treeErrorMessage}` : '，请稍后重试。'}
          </div>
          <div className={empty}>
            <button
              type="button"
              onClick={() => void refetchTree()}
              data-testid="sessions-retry"
              style={{
                background: 'none',
                border: '1px solid var(--haze-color-border)',
                borderRadius: '6px',
                padding: '4px 12px',
                color: 'inherit',
                cursor: 'pointer',
                font: 'inherit',
              }}
            >
              重试
            </button>
          </div>
        </div>
      ) : null}
      {showRecycle ? (
        <RecycleBin projectId={projectId} />
      ) : !isError ? (
        <>
          {contentError && searching ? (
            <div className={errorBar} role="alert" data-testid="session-search-error">
              会话搜索失败
              {contentErrorMessage ? `：${contentErrorMessage}` : '，请稍后重试。'}{' '}
              <button type="button" onClick={refetchContent} data-testid="session-search-retry">
                重试
              </button>
            </div>
          ) : null}
          {!isLoading &&
          !contentError &&
          visibleTree.length === 0 &&
          unboundCliRoots.length === 0 &&
          extraMatches.length === 0 ? (
            <div className={empty} aria-live="polite">
              {searching ? (contentPending ? '搜索中…' : '无匹配会话') : '该项目下暂无会话'}
            </div>
          ) : null}
          {visibleTree.length > 0 && (
            <BranchTree
              nodes={visibleTree}
              activeId={activeId}
              onSelect={onSelect}
              onDelete={handleDelete}
              onRename={handleRename}
              deleting={del.isPending}
            />
          )}
          {unboundCliRoots.length > 0 && (
            <div className={matchSection} data-testid="unbound-cli-section">
              <div className={matchHeader}>CLI 会话（未绑定项目）</div>
              <BranchTree
                nodes={unboundCliRoots}
                activeId={activeId}
                onSelect={onSelect}
                onDelete={handleDelete}
                onRename={handleRename}
                deleting={del.isPending}
              />
            </div>
          )}
          {extraMatches.length > 0 && (
            <div className={matchSection}>
              <div className={matchHeader}>消息内容匹配</div>
              {extraMatches.map((r) => (
                <button
                  key={r.session.id}
                  type="button"
                  className={matchRow}
                  onClick={() => onSelect(r.session.id)}
                  data-testid={`content-match-${r.session.id}`}
                  title={r.session.title}
                >
                  <span className={matchIcon}>🔎</span>
                  <span className={matchTitle}>{r.session.title}</span>
                </button>
              ))}
            </div>
          )}
          {!isLoading && (
            <div className={cliHint} data-testid="cli-session-hint">
              已续接的 CLI 会话（c0de chat --continue）与 Web 会话同树显示；一次性 CLI 问答 30
              天后自动清理，不在此显示。`c0de sessions list` 可查看全部会话。
            </div>
          )}
        </>
      ) : null}
      {pendingDelete && (
        <Dialog
          testId="delete-session-dialog"
          onClose={() => {
            if (del.isPending) return
            setPendingDelete(null)
          }}
          closeDisabled={del.isPending}
          title="删除会话"
          footer={
            <>
              <button
                type="button"
                className={addBtn}
                disabled={del.isPending}
                onClick={() => setPendingDelete(null)}
              >
                取消
              </button>
              <button
                type="button"
                className={addBtn}
                data-testid="delete-session-confirm"
                disabled={del.isPending}
                onClick={confirmDelete}
              >
                {del.isPending ? '删除中…' : '移入回收站'}
              </button>
            </>
          }
        >
          <div className={deleteDesc} data-testid="delete-session-detail">
            「{pendingDelete.title || '未命名会话'}」及其全部消息将移入回收站，60 天内可恢复。
            {pendingDelete.branches > 0 && (
              <>
                <br />其 {pendingDelete.branches} 个派生会话（分支/子任务）将一并移入回收站。
              </>
            )}
          </div>
          {deleteError && (
            <div className={errorBar} role="alert" data-testid="delete-error">
              删除失败：{deleteError}
            </div>
          )}
        </Dialog>
      )}
      {permPrompt && (
        <Dialog
          testId="import-permissions-dialog"
          onClose={() => setPermPrompt(null)}
          title="导入会话：权限状态"
          footer={
            <>
              <button type="button" className={addBtn} onClick={() => setPermPrompt(null)}>
                取消
              </button>
              <button
                type="button"
                className={addBtn}
                data-testid="import-permissions-continue"
                onClick={() => {
                  const prompt = permPrompt
                  setPermPrompt(null)
                  void continueImport(prompt.data, prompt.original, migratePermissions)
                }}
              >
                继续导入
              </button>
            </>
          }
        >
          <div className={importPermDesc} data-testid="import-permissions-detail">
            该会话导出包含权限状态：{permPrompt.detail}。这些授权一旦迁移，导入后在会话里立即生效——
            相关工具不再向你确认。
          </div>
          <label className={importPermRow}>
            <input
              type="checkbox"
              checked={migratePermissions}
              onChange={(e) => setMigratePermissions(e.target.checked)}
              data-testid="import-permissions-migrate"
            />
            随迁权限状态（导入后这些工具免确认执行）
          </label>
          <div className={importPermHint}>
            默认不勾选：只导入消息，权限按目标项目的默认设置重新开始确认。
          </div>
        </Dialog>
      )}
      {importChoice && (
        <Dialog
          testId="import-target-dialog"
          onClose={() => setImportChoice(null)}
          title="选择导入目标"
          footer={
            <>
              <button type="button" className={addBtn} onClick={() => setImportChoice(null)}>
                取消
              </button>
              <button
                type="button"
                className={addBtn}
                onClick={() => {
                  const choice = importChoice
                  setImportChoice(null)
                  void doImport(choice.data, projectId, choice.importPermissions)
                }}
              >
                导入到当前项目
              </button>
              <button
                type="button"
                className={addBtn}
                data-testid="import-to-original"
                onClick={() => {
                  const choice = importChoice
                  setImportChoice(null)
                  void doImport(choice.data, choice.original.id, choice.importPermissions)
                }}
              >
                恢复到原项目「{importChoice.original.name ?? '未命名项目'}」
              </button>
            </>
          }
        >
          该会话导出自项目「{importChoice.original.name ?? '未命名项目'}」（
          {importChoice.original.worktree}
          ）。导入到哪个项目？继续对话时工具将在目标项目的工作目录中执行。
        </Dialog>
      )}
    </nav>
  )
}
