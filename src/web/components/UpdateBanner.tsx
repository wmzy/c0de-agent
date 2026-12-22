import { css } from '@linaria/core'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { DangerConfirmDialog } from '@/components/DangerConfirmDialog.js'
import {
  type UpdateRun,
  type UpdateTerminal,
  updateAPI,
  updateStatusKey,
} from '@/services/update.js'
import { ellipsisCss } from '@/styles/shared.js'
import { storageGet, storageSet } from '@/utils/storage.js'

const impactList = css`
  margin-top: 8px;
  font-size: 12px;
  & ul {
    margin: 4px 0 8px;
    padding-left: 18px;
    & li {
      margin: 2px 0;
    }
  }
`

const impactHead = css`
  font-weight: 600;
  color: var(--haze-color-text);
`

const impactMeta = css`
  color: var(--haze-color-text-secondary);
  font-size: 11px;
`

const rerunOption = css`
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--haze-color-text-secondary);
  & input {
    vertical-align: middle;
    margin-right: 4px;
  }
  & code {
    font-size: 11px;
    color: var(--haze-color-text);
  }
`

const banner = css`
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 12px;
  background: var(--haze-color-bg-subtle);
  border-bottom: 1px solid var(--haze-color-border);
  color: var(--haze-color-text);
  font-size: 12px;
  flex-shrink: 0;
`

const dot = css`
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--haze-color-primary);
  flex-shrink: 0;
`

const text = css`
  ${ellipsisCss}
  flex: 1;
  line-height: 1;
`

const actions = css`
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
`

const btn = css`
  background: var(--haze-color-text);
  color: var(--haze-color-bg);
  border: none;
  border-radius: 3px;
  padding: 3px 10px;
  font-size: 12px;
  line-height: 1.2;
  cursor: pointer;
  /* WCAG 2.5.8 触达目标 24×24 下限（与 BranchTree.delBtn / TopBar.brand 同口径）。
   * 原先 3px 内边距把按钮压到实测 20px 高、36px 宽——「稍后」两个字的文字按钮
   * 在触屏上是全应用最小的可点目标之一，点击「立即应用」却会中止进行中的对话与
   * 终端进程，误触的代价高、目标又小。 */
  min-height: 24px;
  min-width: 24px;
  display: inline-flex;
  align-items: center;
  &:hover {
    opacity: 0.85;
  }
  &:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
`

const linkBtn = css`
  background: transparent;
  color: var(--haze-color-text-secondary);
  border: none;
  padding: 3px 6px;
  font-size: 12px;
  line-height: 1.2;
  cursor: pointer;
  text-decoration: underline;
  /* 同 btn：文字按钮的视觉高度比实心按钮更矮，触达下限同样补齐 */
  min-height: 24px;
  display: inline-flex;
  align-items: center;
  &:hover {
    color: var(--haze-color-text);
  }
`

const POLL_INTERVAL = 5 * 60 * 1000

const DISMISS_KEY = 'c0de-agent:updateDismissed'

function loadDismissed(): string | null {
  return storageGet(DISMISS_KEY)
}

function saveDismissed(version: string): void {
  storageSet(DISMISS_KEY, version)
}

export function UpdateBanner() {
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(loadDismissed)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [rerunIds, setRerunIds] = useState<Set<string>>(new Set())
  const { data } = useQuery({
    queryKey: updateStatusKey(),
    queryFn: updateAPI.status,
    refetchInterval: POLL_INTERVAL,
    retry: false,
  })

  const apply = useMutation({
    mutationFn: updateAPI.apply,
  })

  const applyErr = apply.error as unknown as { code?: string; details?: { command?: string } }
  const errCode = applyErr?.code
  const devUnavailable = errCode === 'HOT_UPDATE_UNAVAILABLE'
  const manual = apply.isError
    ? (() => {
        const command = applyErr?.details?.command ?? 'npm install -g c0de-agent'
        return errCode === 'MANUAL_UPDATE_REQUIRED' || errCode === 'INSTALL_FAILED'
          ? { command }
          : null
      })()
    : null

  if (!data?.hasUpdate) return null
  if (dismissedVersion === data.latestVersion) return null

  const applying = apply.isPending
  const dismiss = () => {
    setDismissedVersion(data.latestVersion)
    saveDismissed(data.latestVersion)
  }
  return (
    <div className={banner} data-testid="update-banner" role="status">
      <span className={dot} aria-hidden="true" />
      <span className={text}>
        发现新版本 <strong>{data.latestVersion}</strong>（当前 {data.currentVersion}）
        {apply.isSuccess ? '· 新版本已就绪：后续请求已落到新实例，请刷新页面完成界面切换' : null}
        {manual ? '· 无法自动更新，请手动执行以下命令' : null}
        {devUnavailable ? '· 开发模式（vite dev）不支持热更新，请使用独立 c0de serve' : null}
        {apply.isError && !manual && !devUnavailable
          ? '· 热更新失败，请稍后重试或使用 c0de update --apply'
          : null}
      </span>
      {manual && (
        <span
          className={text}
          data-testid="manual-update-hint"
          style={{ color: 'var(--haze-color-warning)' }}
        >
          <code>{manual.command}</code>（完成后请重启 c0de serve 生效）
        </span>
      )}
      <span className={actions}>
        {apply.isSuccess && (
          <button
            type="button"
            className={btn}
            onClick={() => window.location.reload()}
            data-testid="update-reload"
          >
            刷新页面
          </button>
        )}
        {!apply.isSuccess && !manual && !devUnavailable && (
          <button
            type="button"
            className={btn}
            disabled={applying}
            onClick={() => {
              setRerunIds(new Set())
              setConfirmOpen(true)
            }}
            data-testid="update-apply"
          >
            {applying ? '应用中…' : '立即应用'}
          </button>
        )}
        {applying ? (
          <button
            type="button"
            className={linkBtn}
            disabled
            title="热更新进行中，结果出来后才可稍后"
            data-testid="update-dismiss"
          >
            稍后
          </button>
        ) : apply.isSuccess ? null : (
          <button type="button" className={linkBtn} onClick={dismiss} data-testid="update-dismiss">
            稍后
          </button>
        )}
      </span>
      <DangerConfirmDialog
        open={confirmOpen}
        title="应用更新"
        confirmWord={data.latestVersion}
        confirmLabel="立即应用"
        busy={applying}
        onConfirm={() => {
          setConfirmOpen(false)
          apply.mutate([...rerunIds])
        }}
        onClose={() => setConfirmOpen(false)}
        description={
          <div>
            将更新到版本 <strong>{data.latestVersion}</strong>。热更新会暂停进行中的对话任务
            （未达安全点的任务可能被中止），并关闭所有终端面板——终端里正在运行的进程 （如 dev
            server）会停止；更新完成后将在原位重建 shell，可在刷新页面后继续使用。
            <ImpactList
              runs={data?.impact?.runs ?? []}
              terminals={data?.impact?.terminals ?? []}
              pendingPermissionCount={data?.impact?.pendingPermissionCount ?? 0}
              rerunIds={rerunIds}
              onToggleRerun={(id) =>
                setRerunIds((prev) => {
                  const next = new Set(prev)
                  if (next.has(id)) next.delete(id)
                  else next.add(id)
                  return next
                })
              }
            />
          </div>
        }
      />
    </div>
  )
}

function ImpactList({
  runs,
  terminals,
  pendingPermissionCount,
  rerunIds,
  onToggleRerun,
}: {
  runs: UpdateRun[]
  terminals: UpdateTerminal[]
  pendingPermissionCount: number
  rerunIds: Set<string>
  onToggleRerun: (id: string) => void
}) {
  const hasAny = runs.length > 0 || terminals.length > 0 || pendingPermissionCount > 0
  if (!hasAny) return null
  return (
    <div className={impactList}>
      {runs.length > 0 && (
        <>
          <div className={impactHead}>将中断 {runs.length} 个进行中的对话：</div>
          <ul>
            {runs.map((r) => (
              <li key={r.sessionId}>
                {r.title}
                {r.agentType ? `（${r.agentType}）` : ''}
                {r.currentTool ? (
                  <span className={impactMeta}>
                    {' '}
                    · 正在执行工具 {r.currentTool}——更新会先等待其完成；若超时未完成将被强制中止，
                    其子进程会被终止
                  </span>
                ) : r.status === 'paused' ? (
                  <span className={impactMeta}> · 已暂停（安全点）</span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
      {pendingPermissionCount > 0 && (
        <div className={impactHead}>
          有 {pendingPermissionCount} 个等待确认的权限请求：更新后弹窗将失效（该工具按拒绝处理），
          请先处理或更新后在时间线中重发。
        </div>
      )}
      {terminals.length > 0 && (
        <>
          <div className={impactHead}>将关闭 {terminals.length} 个终端面板：</div>
          <ul>
            {terminals.map((t) => (
              <li key={t.id}>
                {t.title}{' '}
                <span className={impactMeta}>
                  ({t.shell} · {t.cwd})
                </span>
                {t.command && (
                  <label className={rerunOption}>
                    <input
                      type="checkbox"
                      checked={rerunIds.has(t.id)}
                      onChange={() => onToggleRerun(t.id)}
                      data-testid={`rerun-${t.id}`}
                    />{' '}
                    更新后自动重启 <code>{t.command}</code>
                  </label>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
