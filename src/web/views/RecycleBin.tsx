import { css } from '@linaria/core'
import type { Session } from '@shared/types/message.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { DangerConfirmDialog } from '@/components/DangerConfirmDialog.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import {
  invalidateSessionLists,
  useDeletedOrphans,
  useDeletedOrphansCount,
  useDeletedSessions,
  useRestoreSession,
} from '@/hooks/useSession.js'
import { useSessionContentSearch } from '@/hooks/useSessionContentSearch.js'
import {
  type DeletedKanbanBoard,
  deletedKanbanKey,
  kanbanAPI,
  kanbanKey,
  kanbanRootKey,
  type MergedBoardCounts,
} from '@/services/kanban.js'
import { deletedSessionsKey, sessionAPI } from '@/services/session.js'
import { ellipsisCss } from '@/styles/shared.js'
import { messageOf } from '@/utils/errors.js'
import { formatDate, formatDateTime } from '@/utils/format.js'
import { ErrorBar } from '@/views/_shared/ErrorBar.js'
import {
  empty,
  errorBar,
  noticeBar,
  restoreBtn,
  searchInput,
} from '@/views/_shared/recycleStyles.js'
import { buildDeletedTreeIndex, countDeletedDescendants } from '@/views/_shared/recycleTree.js'

function mergeNotice(base: string, merged?: MergedBoardCounts): string {
  if (!merged) return base
  const parts = [
    merged.mergedCards > 0 ? `${merged.mergedCards} 张卡片` : null,
    merged.mergedColumns > 0 ? `${merged.mergedColumns} 个列` : null,
    merged.mergedLabels > 0 ? `${merged.mergedLabels} 个标签` : null,
  ].filter((x): x is string => x !== null)
  return parts.length > 0 ? `${base}（新增 ${parts.join('、')}）` : base
}

const deletedRow = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  font-size: 13px;
  color: var(--haze-color-text);
  border-bottom: 1px solid var(--haze-color-border);

  & > span:first-child {
    flex: 1;
    ${ellipsisCss}
  }

  & > span:nth-child(2) {
    color: var(--haze-color-text-secondary);
    font-size: 11px;
    flex-shrink: 0;
  }
`
const sourceBadge = css`
  flex-shrink: 0;
  padding: 1px 6px;
  font-size: 10px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  color: var(--haze-color-text-secondary);
`
const trashHint = css`
  color: var(--haze-color-text-secondary);
  font-size: 11px;
  flex-shrink: 0;
`
const TRASH_RETENTION_DAYS = 60
const TRASH_ABSOLUTE_MAX_DAYS = 365
const TRASH_PURGE_GRACE_DAYS = 7

function daysLeft(baseline: number | null | undefined): number {
  if (!baseline) return TRASH_RETENTION_DAYS
  const ms = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000 - (Date.now() - baseline)
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)))
}

function gracePeriodLabel(purgePendingAt: number): string {
  const deadline = purgePendingAt + TRASH_PURGE_GRACE_DAYS * 24 * 60 * 60 * 1000
  const left = Math.max(0, Math.ceil((deadline - Date.now()) / (24 * 60 * 60 * 1000)))
  return `即将清除 · ${formatDate(deadline)} 前可恢复（剩 ${left} 天）`
}

function expiryLabel(s: Session): string {
  const pending = s.metadata.purgePendingAt
  if (pending) return gracePeriodLabel(pending)
  const seen = s.metadata.trashSeenAt
  if (!seen) {
    const absCap = s.deletedAt ? s.deletedAt + TRASH_ABSOLUTE_MAX_DAYS * 24 * 60 * 60 * 1000 : null
    return absCap != null
      ? `待查看 · 首次打开后保留 ${TRASH_RETENTION_DAYS} 天（最长 ${formatDate(absCap)} 自动清除）`
      : `待查看 · 首次打开后保留 ${TRASH_RETENTION_DAYS} 天`
  }
  const expires = seen + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000
  return `剩 ${daysLeft(seen)} 天 · ${formatDate(expires)} 清除`
}

function kanbanExpiryLabel(b: { deletedAt: number; purgePendingAt: number | null }): string {
  if (b.purgePendingAt) return gracePeriodLabel(b.purgePendingAt)
  const expires = b.deletedAt + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000
  return `${formatDate(expires)} 进入宽限`
}

function adoptedNote(restored: { adoptedCount?: number } | undefined): string {
  const n = restored?.adoptedCount ?? 0
  return n > 0 ? `；连带还原的 ${n} 个会话已一并归属` : ''
}

function ancestorNote(d: RestoreResult | undefined): string {
  const n = d?.restoredAncestorCount ?? 0
  if (n <= 0 || !d) return ''
  return `${d.crossedBatchAncestor ? '；同时连带还原了' : '；已连带还原'} ${n} 个父会话以保证会话树完整`
}

function leftBehindNote(d: RestoreResult | undefined): string {
  const n = d?.leftBehindDescendantCount ?? 0
  return n > 0 ? `；另有 ${n} 个分支未随本次恢复（删除批次不同），可在回收站单独恢复` : ''
}

type RestoreResult = Awaited<ReturnType<typeof sessionAPI.restore>>
type RestoreMode = 'project' | 'current-project' | 'recreate'

function restoreNotice(
  s: Pick<Session, 'title' | 'source'>,
  d: RestoreResult | undefined,
  mode: RestoreMode,
): { notice: string | null; orphaned: boolean } {
  const withCounts = (core: string): string => {
    const tail = ancestorNote(d) + leftBehindNote(d)
    return tail ? core + tail : `${core}。`
  }
  if (d?.orphaned) {
    return {
      notice: withCounts(`「${s.title}」已恢复，但原项目目录已不存在，会话未归属任何项目`),
      orphaned: true,
    }
  }
  if (mode === 'recreate') {
    if (d?.recreatedProject) {
      const name = d.recreatedProject.name ?? '未命名项目'
      return {
        notice: withCounts(
          `「${s.title}」已恢复，并重新创建了原项目「${name}」——该项目此前已删除，现在从回收站恢复而重建${adoptedNote(d)}`,
        ),
        orphaned: false,
      }
    }
    return {
      notice: withCounts(`「${s.title}」已恢复并归属到原项目${adoptedNote(d)}`),
      orphaned: false,
    }
  }
  if (mode === 'current-project') {
    return {
      notice: withCounts(`「${s.title}」已恢复并归属到当前项目${adoptedNote(d)}`),
      orphaned: false,
    }
  }
  if (d?.rebound) {
    return {
      notice: `「${s.title}」已恢复并重新归属到项目${ancestorNote(d)}${adoptedNote(d)}${leftBehindNote(d)}`,
      orphaned: false,
    }
  }
  if (s.source === 'cli') {
    return {
      notice: `「${s.title}」已恢复。CLI 会话与 Web 会话同树显示（未绑定项目时在列表底部分组）。${ancestorNote(d)}${leftBehindNote(d)}`,
      orphaned: false,
    }
  }
  return { notice: (ancestorNote(d) + leftBehindNote(d)).slice(1) || null, orphaned: false }
}

export function RecycleBin({ projectId }: { projectId: string }) {
  const {
    data: deleted,
    isLoading,
    isError,
    error: listError,
    refetch,
  } = useDeletedSessions(projectId)
  const [orphansOpen, setOrphansOpen] = useState(false)
  const {
    data: orphanCountData,
    isError: orphanCountError,
    error: orphanCountErrorObj,
    refetch: refetchOrphanCount,
  } = useDeletedOrphansCount()
  const {
    data: orphans,
    isLoading: orphansLoading,
    isError: orphansError,
    error: orphansErrorObj,
    refetch: refetchOrphans,
  } = useDeletedOrphans(orphansOpen)
  const toggleOrphans = () => setOrphansOpen((v) => !v)
  const touchedOrphansSeen = useRef(false)
  useEffect(() => {
    if (!orphansOpen) {
      touchedOrphansSeen.current = false
      return
    }
    if (touchedOrphansSeen.current || orphans === undefined) return
    touchedOrphansSeen.current = true
    sessionAPI.touchOrphansSeen().catch(() => {})
  }, [orphansOpen, orphans])
  const restore = useRestoreSession()
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [orphanId, setOrphanId] = useState<string | null>(null)

  const {
    data: deletedBoardsData,
    isError: deletedBoardsError,
    error: deletedBoardsErrorObj,
    refetch: refetchDeletedBoards,
  } = useQuery({
    queryKey: deletedKanbanKey(),
    queryFn: () => kanbanAPI.deletedBoards().then((d) => d.boards),
  })
  const deletedBoards = deletedBoardsData ?? []
  const restoreBoardMut = useMutation({
    mutationFn: (v: { boardId: string; projectId: string }) =>
      kanbanAPI.restoreDeletedBoard(v.boardId, v.projectId),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: deletedKanbanKey() })
      qc.invalidateQueries({ queryKey: kanbanKey(v.projectId) })
    },
  })
  const restoreBoardToOriginalMut = useMutation({
    mutationFn: (boardId: string) => kanbanAPI.restoreDeletedBoardToOriginal(boardId),
    onSuccess: () => qc.invalidateQueries({ queryKey: kanbanRootKey() }),
  })
  const destroyBoardMut = useMutation({
    mutationFn: (boardId: string) => kanbanAPI.destroyDeletedBoard(boardId),
    onError: (e: unknown) => setError(`彻底删除看板失败：${messageOf(e)}`),
  })

  const {
    search,
    setSearch,
    debounced: searchDebounced,
    results: searchMatches,
    pending: searchPending,
    error: searchError,
    errorMessage: searchErrorMessage,
    refetch: refetchSearch,
  } = useSessionContentSearch(projectId, { includeDeleted: true })

  const rebindMut = useMutation({
    mutationFn: (id: string) => sessionAPI.rebind(id, projectId),
    onSuccess: () => {
      void invalidateSessionLists(qc, { deleted: true })
      setNotice(null)
      setOrphanId(null)
    },
    onError: (e: unknown) => setError(`归属到当前项目失败：${messageOf(e)}`),
  })

  const removeForever = useMutation({
    mutationFn: (id: string) => sessionAPI.removeForever(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: deletedSessionsKey() })
    },
    onError: (e: unknown) => setError(`彻底删除失败：${messageOf(e)}`),
  })

  const emptyTrashMut = useMutation({
    mutationFn: () => sessionAPI.emptyTrash(projectId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: deletedSessionsKey() })
      setNotice(null)
    },
    onError: (e: unknown) => setError(`清空回收站失败：${messageOf(e)}`),
  })

  const [removeTarget, setRemoveTarget] = useState<{
    session: Session
    descendants: number
  } | null>(null)
  const [boardRemoveTarget, setBoardRemoveTarget] = useState<DeletedKanbanBoard | null>(null)
  const [showEmptyTrash, setShowEmptyTrash] = useState(false)

  if (isLoading) return <div className={empty}>加载中…</div>
  if (isError) {
    return (
      <ErrorBar
        label="回收站加载失败"
        message={listError ? messageOf(listError) : null}
        onRetry={() => refetch()}
        testId="trash-load-error"
        retryTestId="trash-retry"
      />
    )
  }

  const deletedList = deleted ?? []
  const orphanCountErrText = orphanCountErrorObj ? messageOf(orphanCountErrorObj) : null
  const deletedBoardsErrText = deletedBoardsErrorObj ? messageOf(deletedBoardsErrorObj) : null
  const orphansErrText = orphansErrorObj ? messageOf(orphansErrorObj) : null
  const deletedIds = new Set(deletedList.map((s) => s.id))
  const hasDeletedParent = (s: Session): boolean =>
    s.parentId !== null && deletedIds.has(s.parentId)

  const sortedDeleted = [...deletedList].sort((a, b) => {
    const pa = a.metadata.purgePendingAt
    const pb = b.metadata.purgePendingAt
    if (pa && !pb) return -1
    if (!pa && pb) return 1
    if (pa && pb) return pa - pb
    const sa = a.metadata.trashSeenAt
    const sb = b.metadata.trashSeenAt
    if (sa && sb) return sa - sb
    if (sa) return -1
    if (sb) return 1
    return (b.deletedAt ?? 0) - (a.deletedAt ?? 0)
  })
  const isSearching = searchDebounced.length >= 1
  const rows = isSearching ? (searchMatches?.map((r) => r.session) ?? []) : sortedDeleted
  const orphanRows = isSearching
    ? (orphans ?? []).filter((s) => s.title.toLowerCase().includes(searchDebounced.toLowerCase()))
    : (orphans ?? [])

  const pendingPurgeCount = deletedList.filter((s) => s.metadata.purgePendingAt).length

  const orphanCount = orphanCountData?.count ?? 0
  const trashEmpty =
    deletedList.length === 0 &&
    deletedBoards.length === 0 &&
    orphanCount === 0 &&
    !orphanCountError &&
    !deletedBoardsError
  const showSearch = deletedList.length > 0 || orphanCount > 0 || deletedBoards.length > 0

  const deletedIndex = buildDeletedTreeIndex(deletedList)
  const orphanIndex = buildDeletedTreeIndex(orphans ?? [])
  const trashDescendantsOf = (s: Session): number =>
    countDeletedDescendants(s.projectId ? deletedIndex : orphanIndex, s.id)
  const deletedAncestorsOf = (s: Session): Session[] => {
    const out: Session[] = []
    const byId = new Map([...deletedList, ...(orphans ?? [])].map((d) => [d.id, d]))
    let pid = s.parentId
    const seen = new Set<string>()
    while (pid && !seen.has(pid)) {
      seen.add(pid)
      const p = byId.get(pid)
      if (!p) break
      out.push(p)
      pid = p.parentId
    }
    return out
  }

  const confirmRestore = (s: Session, descendants: number): boolean => {
    const ancestors = deletedAncestorsOf(s)
    if (descendants <= 0 && ancestors.length === 0) return true
    const parts = [`恢复「${s.title}」？`]
    if (descendants > 0) parts.push(`其 ${descendants} 个派生会话将一并恢复。`)
    if (ancestors.length > 0) {
      parts.push(
        `为保持会话树完整，已删除的父会话将一并恢复：${ancestors
          .map((a) => `「${a.title}」`)
          .join('、')}。`,
      )
    }
    return window.confirm(parts.join('\n'))
  }

  const handleRemoveForever = (s: Session) => {
    setRemoveTarget({ session: s, descendants: trashDescendantsOf(s) })
  }

  const dangerButton = (onClick: () => void, disabled: boolean, testId: string) => (
    <button
      type="button"
      className={restoreBtn}
      style={{ color: 'var(--haze-color-danger)' }}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      title="彻底删除，不可恢复"
    >
      彻底删除
    </button>
  )

  const runRestore = (
    s: Session,
    descendants: number,
    variables: Parameters<typeof restore.mutate>[0],
    mode: RestoreMode,
  ) => {
    if (!confirmRestore(s, descendants)) return
    restore.mutate(variables, {
      onError: (e: unknown) => setError(`恢复失败：${messageOf(e)}`),
      onSuccess: (d) => {
        setError(null)
        const restored = restoreNotice(s, d, mode)
        setNotice(restored.notice)
        setOrphanId(restored.orphaned ? s.id : null)
      },
    })
  }

  const handleEmptyTrash = () => {
    setShowEmptyTrash(true)
  }

  const purgeSessionTitle = removeTarget?.session.title || '未命名会话'
  const purgeBoardName = boardRemoveTarget?.projectName || '未命名项目'

  return (
    <div>
      {error && (
        <div className={errorBar} role="alert" data-testid="restore-error">
          {error}
        </div>
      )}
      {notice && (
        <div className={noticeBar} data-testid="restore-notice">
          <span>{notice}</span>
          {orphanId && (
            <button
              type="button"
              className={restoreBtn}
              onClick={() => rebindMut.mutate(orphanId)}
              disabled={rebindMut.isPending}
              data-testid="rebind-orphan"
              title="把该会话归属到当前项目，之后可在本项目会话列表中打开"
            >
              归属到当前项目
            </button>
          )}
        </div>
      )}
      {pendingPurgeCount > 0 && (
        <div className={noticeBar} data-testid="purge-pending-notice">
          <span style={{ color: 'var(--haze-color-warning)' }}>
            {pendingPurgeCount} 条已到期进入 {TRASH_PURGE_GRACE_DAYS}{' '}
            天宽限期：恢复可保留，逾期自动清除
          </span>
        </div>
      )}
      {trashEmpty && (
        <div className={empty} data-testid="trash-empty">
          回收站为空
        </div>
      )}
      {!trashEmpty && deletedList.length === 0 && (
        <div className={empty} data-testid="trash-project-empty">
          本项目回收站为空
          {orphanCount > 0
            ? `，未归属项目的 ${orphanCount} 条会话在下方`
            : deletedBoards.length > 0
              ? `，${deletedBoards.length} 个未归属看板在下方`
              : ''}
        </div>
      )}
      {deletedList.length > 0 && (
        <div className={deletedRow}>
          <span className={trashHint}>
            自首次打开回收站看到该分组起保留 {TRASH_RETENTION_DAYS} 天（分组内条目同时起算），
            到期后宽限 {TRASH_PURGE_GRACE_DAYS} 天；从未查看的条目自删除起最长保留 365 天
          </span>
          <button
            type="button"
            className={restoreBtn}
            onClick={handleEmptyTrash}
            disabled={emptyTrashMut.isPending}
            data-testid="empty-trash"
          >
            清空回收站
          </button>
        </div>
      )}
      {showSearch && (
        <>
          <SyncedInput
            className={searchInput}
            type="search"
            placeholder="搜索回收站标题或消息内容…"
            aria-label="搜索回收站标题或消息内容"
            value={search}
            onChange={(v) => setSearch(v)}
            data-testid="trash-search"
          />
          {isSearching && !orphansOpen && orphanCount > 0 && (
            <div className={trashHint} data-testid="orphan-search-hint">
              「未归属项目」分组不参与上方搜索（它们不属于当前项目）；展开该分组后可在组内按标题筛选。
            </div>
          )}
          {searchError && isSearching ? (
            <ErrorBar
              label="回收站搜索失败"
              message={searchErrorMessage}
              onRetry={refetchSearch}
              testId="trash-search-error"
              retryTestId="trash-search-retry"
            />
          ) : null}
          {rows.length === 0 && isSearching && !searchError ? (
            <div className={empty}>
              {searchPending ? '搜索中…' : `本项目回收站内没有匹配「${searchDebounced}」的会话`}
            </div>
          ) : null}
          {rows.map((s) => {
            const descendants = countDeletedDescendants(deletedIndex, s.id)
            return (
              <div key={s.id} className={deletedRow}>
                <span title={s.title}>{s.title}</span>
                {hasDeletedParent(s) && (
                  <span
                    style={{ color: 'var(--haze-color-warning)', fontSize: 11, flexShrink: 0 }}
                    data-testid={`deleted-parent-${s.id}`}
                  >
                    父会话已删除（恢复时一并还原）
                  </span>
                )}
                <span title={s.deletedAt ? formatDateTime(s.deletedAt) : ''}>{expiryLabel(s)}</span>
                {s.source === 'cli' && (
                  <span
                    className={sourceBadge}
                    data-testid={`cli-source-${s.id}`}
                    title="CLI 会话（c0de chat）。恢复后与 Web 会话同树显示"
                  >
                    CLI
                  </span>
                )}
                <button
                  type="button"
                  className={restoreBtn}
                  onClick={() => runRestore(s, descendants, { id: s.id, projectId }, 'project')}
                  data-testid={`restore-${s.id}`}
                  disabled={restore.isPending}
                >
                  恢复
                </button>
                {dangerButton(
                  () => handleRemoveForever(s),
                  removeForever.isPending,
                  `remove-forever-${s.id}`,
                )}
              </div>
            )
          })}
        </>
      )}
      {orphanCountError && (
        <ErrorBar
          label="未归属项目会话读取失败"
          message={orphanCountErrText}
          onRetry={() => void refetchOrphanCount()}
          testId="orphan-count-error"
          retryTestId="orphan-count-retry"
        />
      )}
      {deletedBoardsError && (
        <ErrorBar
          label="未归属看板读取失败"
          message={deletedBoardsErrText}
          onRetry={() => void refetchDeletedBoards()}
          testId="orphan-kanban-error"
          retryTestId="orphan-kanban-retry"
        />
      )}
      {(orphanCountData?.count ?? 0) > 0 && (
        <>
          <div className={deletedRow} data-testid="orphan-trash-header">
            <button
              type="button"
              className={restoreBtn}
              onClick={toggleOrphans}
              aria-expanded={orphansOpen}
              data-testid="orphan-trash-toggle"
              title={orphansOpen ? '收起未归属项目的会话' : '展开未归属项目的会话'}
            >
              {orphansOpen ? '\u25BE' : '\u25B8'}
            </button>
            <span style={{ color: 'var(--haze-color-warning)', fontSize: 12 }}>
              未归属项目（{orphanCountData?.count ?? 0}{' '}
              条，来自已删除的项目；恢复时可重建原项目或归属到当前项目）
            </span>
          </div>
          {orphansOpen && orphansError && (
            <ErrorBar
              label="未归属项目会话列表读取失败"
              message={orphansErrText}
              onRetry={() => void refetchOrphans()}
              testId="orphan-list-error"
              retryTestId="orphan-list-retry"
            />
          )}
          {orphansOpen && !orphansError && orphansLoading && (
            <div className={deletedRow} data-testid="orphan-list-loading">
              加载中…
            </div>
          )}
          {orphansOpen &&
            !orphansError &&
            !orphansLoading &&
            isSearching &&
            orphanRows.length === 0 && (
              <div className={empty} data-testid="orphan-search-empty">
                未归属项目分组内没有匹配「{searchDebounced}」的会话
              </div>
            )}
          {orphansOpen &&
            !orphansError &&
            orphanRows.map((s) => (
              <div key={s.id} className={deletedRow} data-testid={`orphan-${s.id}`}>
                <span title={s.worktreePath ?? s.title}>{s.title}</span>
                <span title={s.deletedAt ? formatDateTime(s.deletedAt) : ''}>{expiryLabel(s)}</span>
                <button
                  type="button"
                  className={restoreBtn}
                  onClick={() =>
                    runRestore(
                      s,
                      trashDescendantsOf(s),
                      { id: s.id, projectId, restoreMode: 'current-project' },
                      'current-project',
                    )
                  }
                  data-testid={`restore-orphan-${s.id}`}
                  title="恢复并归属到当前项目（不重建原项目）"
                  disabled={restore.isPending}
                >
                  恢复到当前项目
                </button>
                <button
                  type="button"
                  className={restoreBtn}
                  onClick={() => runRestore(s, trashDescendantsOf(s), { id: s.id }, 'recreate')}
                  data-testid={`restore-orphan-recreate-${s.id}`}
                  title="恢复并在原目录重建项目（若目录仍存在）"
                  disabled={restore.isPending}
                >
                  恢复并重建原项目
                </button>
                {dangerButton(
                  () => handleRemoveForever(s),
                  removeForever.isPending,
                  `remove-orphan-${s.id}`,
                )}
              </div>
            ))}
        </>
      )}
      {(deletedBoards?.length ?? 0) > 0 && (
        <>
          <div className={deletedRow} data-testid="orphan-kanban-header">
            <span style={{ color: 'var(--haze-color-warning)', fontSize: 12 }}>
              未归属看板（{deletedBoards?.length ?? 0} 个，来自已删除的项目；删除后保留{' '}
              {TRASH_RETENTION_DAYS} 天，到期宽限 {TRASH_PURGE_GRACE_DAYS} 天再自动清除）
            </span>
          </div>
          {deletedBoards?.map((b) => (
            <div key={b.id} className={deletedRow} data-testid={`orphan-kanban-${b.id}`}>
              <span title={`看板来自「${b.projectName}」`}>
                📋 {b.projectName}（{b.cardCount} 张卡片）
              </span>
              <span title={formatDateTime(b.deletedAt)}>{kanbanExpiryLabel(b)}</span>
              <button
                type="button"
                className={restoreBtn}
                onClick={() =>
                  restoreBoardMut.mutate(
                    { boardId: b.id, projectId },
                    {
                      onSuccess: (d) =>
                        setNotice(
                          mergeNotice(`看板「${b.projectName}」已合并到当前项目看板。`, d?.merged),
                        ),
                      onError: (e) => setError(`恢复看板失败：${messageOf(e)}`),
                    },
                  )
                }
                disabled={restoreBoardMut.isPending}
                data-testid={`restore-orphan-kanban-${b.id}`}
                title="合并到当前项目看板（缺失列与卡片并入现有看板；当前项目无看板时等价恢复）"
              >
                合并到当前项目
              </button>
              {b.deletedProjectWorktree && (
                <button
                  type="button"
                  className={restoreBtn}
                  onClick={() =>
                    restoreBoardToOriginalMut.mutate(b.id, {
                      onSuccess: (d) =>
                        setNotice(
                          mergeNotice(
                            d?.recreatedProject
                              ? `看板「${b.projectName}」已恢复，并重新创建了原项目「${d.recreatedProject.name ?? '未命名项目'}」。`
                              : `看板「${b.projectName}」已恢复到原项目。`,
                            d?.merged,
                          ),
                        ),
                      onError: (e) => setError(`恢复看板失败：${messageOf(e)}`),
                    })
                  }
                  disabled={restoreBoardToOriginalMut.isPending}
                  data-testid={`restore-orphan-kanban-recreate-${b.id}`}
                  title="在原有目录重建项目并合并恢复看板（目录仍存在时生效；原目录已有看板时合并）"
                >
                  恢复并重建原项目
                </button>
              )}
              {dangerButton(
                () => setBoardRemoveTarget(b),
                destroyBoardMut.isPending,
                `remove-orphan-kanban-${b.id}`,
              )}
            </div>
          ))}
        </>
      )}
      {removeTarget && (
        <DangerConfirmDialog
          open={true}
          title="彻底删除会话"
          description={`将彻底删除「${purgeSessionTitle}」及其 ${removeTarget.descendants} 个派生会话。`}
          confirmWord={purgeSessionTitle}
          confirmLabel="彻底删除"
          onConfirm={() => {
            const id = removeTarget.session.id
            setRemoveTarget(null)
            removeForever.mutate(id)
          }}
          onClose={() => setRemoveTarget(null)}
        />
      )}
      {boardRemoveTarget && (
        <DangerConfirmDialog
          open={true}
          title="彻底删除看板"
          description={`将彻底删除看板「${purgeBoardName}」及其 ${boardRemoveTarget.cardCount} 张卡片（来自已删除的项目，无法恢复）。`}
          confirmWord={purgeBoardName}
          confirmLabel="彻底删除"
          onConfirm={() => {
            const board = boardRemoveTarget
            setBoardRemoveTarget(null)
            destroyBoardMut.mutate(board.id, {
              onSuccess: () => {
                qc.invalidateQueries({ queryKey: deletedKanbanKey() })
                setNotice(`看板「${board.projectName}」已彻底删除。`)
              },
            })
          }}
          onClose={() => setBoardRemoveTarget(null)}
        />
      )}
      {showEmptyTrash && (
        <DangerConfirmDialog
          open={true}
          title="清空回收站"
          description={`将永久删除本项目的全部 ${deletedList.length} 个回收站会话。`}
          confirmWord="清空"
          confirmLabel="清空回收站"
          onConfirm={() => {
            setShowEmptyTrash(false)
            emptyTrashMut.mutate()
          }}
          onClose={() => setShowEmptyTrash(false)}
        />
      )}
    </div>
  )
}
