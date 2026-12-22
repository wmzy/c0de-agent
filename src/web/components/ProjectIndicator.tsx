import { css } from '@linaria/core'
import { useRouter } from '@native-router/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from 'haze-ui'
import { type ReactNode, useState } from 'react'
import { useControl } from 'react-use-control'
import { AddProjectDialog } from '@/components/AddProjectDialog.js'
import { DangerConfirmDialog } from '@/components/DangerConfirmDialog.js'
import { RelocateProjectDialog } from '@/components/RelocateProjectDialog.js'
import { SyncedInput } from '@/components/SyncedControls.js'
import {
  gitBranchesQueryOptions,
  gitLastCommitQueryOptions,
  invalidateGitState,
} from '@/hooks/gitState.js'
import { useProjects } from '@/hooks/useSession.js'
import { navigateTo } from '@/navigateTo.js'
import { fileAPI } from '@/services/file.js'
import { kanbanAPI } from '@/services/kanban.js'
import { projectAPI, projectsKey } from '@/services/project.js'
import { MOBILE } from '@/styles/breakpoints.js'
import { ellipsisCss } from '@/styles/shared.js'
import { downloadJson } from '@/utils/download.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'
import { isImeComposing } from '@/utils/ime.js'

const indicator = css`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--haze-color-border);
  font-size: 13px;
  color: var(--haze-color-text);
  background: var(--haze-color-bg-subtle);
`

const indicatorInline = css`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: none;
  font-size: 13px;
  color: var(--haze-color-text-secondary);
  background: transparent;
  margin-left: 4px;
  /* 随品牌区收缩（配合 brandGroup min-width:0），项目名省略号截断 */
  min-width: 0;
  /* haze 的 DropdownMenu 会在触发器与本容器之间插入 .haze-DropdownMenu__wrapper，
   * 该 wrapper 未置 min-width:0，flex 子项的自动最小尺寸 = 内容宽度，于是它拒绝
   * 收缩并把按钮整体顶出本容器（390px 实测 wrapper 154px vs 容器 125px，溢出 29px
   * 压住右侧成本徽标，徽标 x=171 被盖住）。直接子级一律放开最小尺寸，逐层
   * min-width:0 链才闭合，溢出止于 projectName 的省略号。 */
  & > * {
    min-width: 0;
  }
`

const triggerBtn = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
`

const projectIcon = css`
  opacity: 0.7;
  flex-shrink: 0;
`

const projectName = css`
  ${ellipsisCss}
  font-weight: 600;
`

const branchTag = css`
  display: inline-flex;
  align-items: center;
  font-family: ui-monospace, monospace;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  flex-shrink: 0;
`

const caret = css`
  font-size: 10px;
  opacity: 0.6;
  margin-left: 1px;
`

const actionsWrap = css`
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
`

const mobileHide = css`
  ${MOBILE} {
    display: none;
  }
`

const triggerReset = css`
  appearance: none;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  padding: 3px 8px;
  margin: 0;
  font: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  /* 随容器收缩，项目名省略号截断 */
  min-width: 0;
  /* haze 的 DropdownMenu__wrapper 是块级容器：块级容器不约束 inline-flex 子项的
   * 宽度，按钮会按内容撑开而无视父级实际宽度（实测 wrapper 已收缩到 125px，按钮仍
   * 154px 并压住右侧成本徽标 20px）。max-width 把按钮夹到父级宽度内，溢出改由
   * 内层 projectName 的省略号承担。 */
  max-width: 100%;
  transition: border-color 0.12s ease;
  &:hover {
    border-color: var(--haze-color-primary);
  }
`

const menuPanel = css`
  max-width: 320px;
  max-height: 360px;
  overflow-y: auto;
`

const itemWrap = css`
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  font-size: 13px;
  text-align: left;
`

const menuItemActive = css`
  font-weight: 600;
  color: var(--haze-color-primary);
`

const menuItemCheck = css`
  width: 14px;
  flex-shrink: 0;
  text-align: center;
`

const menuItemSub = css`
  flex: 1;
  ${ellipsisCss}
`

const menuItemHint = css`
  font-size: 11px;
  color: var(--haze-color-text-secondary);
  opacity: 0.7;
  flex-shrink: 0;
  max-width: 140px;
  ${ellipsisCss}
`

const footerBtn = css`
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 12px;
  border: none;
  background: none;
  font: inherit;
  font-size: 13px;
  text-align: left;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  &:hover {
    background: var(--haze-color-bg-subtle);
    color: var(--haze-color-primary);
  }
`

const branchInput = css`
  width: 100%;
  padding: 6px 12px;
  border: none;
  border-bottom: 1px solid var(--haze-color-border);
  font: inherit;
  font-size: 13px;
  outline: none;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
`

const branchInputError = css`
  padding: 4px 12px;
  font-size: 11px;
  color: var(--haze-color-danger);
`

const menuStatus = css`
  display: block;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const menuStatusError = css`
  display: block;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--haze-color-danger);
  overflow-wrap: anywhere;
`

const branchError = css`
  color: var(--haze-color-danger);
  font-size: 11px;
  max-width: 320px;
  /* git 的失败原因是长句（"Your local changes would be overwritten…"），窄栏下断行 */
  overflow-wrap: anywhere;
`

export function ProjectIndicator({
  projectId,
  actions,
  variant = 'bar',
}: {
  projectId: string
  actions?: ReactNode
  variant?: 'bar' | 'inline'
}) {
  const cls = variant === 'inline' ? indicatorInline : indicator
  const { data: projects, isLoading, isError, error: projectsErr, refetch } = useProjects()
  const project = projects?.find((p) => p.id === projectId)
  const router = useRouter()
  const qc = useQueryClient()

  const [showAddProject, setShowAddProject] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)
  const [showDelete, setShowDelete] = useState(false)
  const [showRelocate, setShowRelocate] = useState(false)

  const deleteMut = useMutation({
    mutationFn: (id: string) => projectAPI.remove(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: projectsKey() })
      navigateTo(router, '/')
    },
    onError: (e: unknown) => {
      setDeleteError(messageOf(e))
    },
  })

  const [exportBusy, setExportBusy] = useState(false)
  const exportBoardAndDelete = async () => {
    if (!project) return
    setExportBusy(true)
    setDeleteError(null)
    try {
      const data = await kanbanAPI.exportBoard(project.id)
      downloadJson(`kanban-${project.id}.json`, data)
      deleteMut.mutate(project.id)
    } catch (err) {
      setDeleteError(messageOfOr(err, '看板导出失败，项目未删除'))
    } finally {
      setExportBusy(false)
    }
  }

  const gitLastCommitQ = useQuery({
    ...gitLastCommitQueryOptions(projectId),
    enabled: !!project?.gitBranch,
  })
  const lastCommit = gitLastCommitQ.data?.commit ?? null

  const [, setProjectsOpen, projectsOpenCtrl] = useControl(false)

  const [branchesOpen, setBranchesOpen, branchesOpenCtrl] = useControl(false)
  const branchesQ = useQuery({
    ...gitBranchesQueryOptions(projectId),
    enabled: branchesOpen,
  })

  const invalidateGitQueries = () => invalidateGitState(qc, projectId)

  const checkoutMut = useMutation({
    mutationFn: (branch: string) => fileAPI.gitCheckout(projectId, branch),
    onSuccess: () => {
      setCheckoutError(null)
      invalidateGitQueries()
    },
    onError: (e: unknown) => {
      setCheckoutError(messageOf(e))
    },
  })

  const createBranchMut = useMutation({
    mutationFn: (name: string) => fileAPI.gitBranchCreate(projectId, name),
    onSuccess: invalidateGitQueries,
  })

  if (!project) {
    const wrapper = variant === 'inline' ? `${actionsWrap} ${mobileHide}` : actionsWrap
    return (
      <div className={cls} data-testid="project-indicator">
        <span className={projectIcon}>{'\u{1F4C2}'}</span>
        {isError ? (
          <>
            <span className={projectName} data-testid="project-name-failed">
              项目信息读取失败
            </span>
            <span className={branchError} role="alert" data-testid="project-list-error">
              {messageOf(projectsErr)}
            </span>
            <button
              type="button"
              className={footerBtn}
              onClick={() => void refetch()}
              data-testid="project-retry"
              style={{ fontSize: 11, padding: '1px 6px' }}
            >
              重试
            </button>
          </>
        ) : isLoading ? (
          <span className={projectName}>读取中…</span>
        ) : (
          <span className={projectName}>默认工作区</span>
        )}
        {actions ? <span className={wrapper}>{actions}</span> : null}
      </div>
    )
  }

  return (
    <div className={cls} data-testid="project-indicator">
      <DropdownMenu open={projectsOpenCtrl} onOpenChange={setProjectsOpen}>
        <DropdownMenuTrigger className={triggerReset}>
          <span className={triggerBtn} data-testid="project-dropdown-trigger">
            <span className={projectIcon}>{'\u{1F4C2}'}</span>
            <span className={projectName}>{project.name ?? '未命名项目'}</span>
            <span className={caret}>{'\u25BE'}</span>
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent className={menuPanel}>
          {(projects ?? []).map((p) => (
            <DropdownMenuItem
              key={p.id}
              className={p.id === projectId ? menuItemActive : undefined}
              onClick={() =>
                navigateTo(router, '/projects/:projectId', { params: { projectId: p.id } })
              }
            >
              <span className={itemWrap} data-testid={`project-dropdown-item-${p.id}`}>
                <span className={menuItemCheck}>{p.id === projectId ? '\u2713' : ''}</span>
                <span className={menuItemSub}>
                  {p.name ?? '未命名项目'}
                  {p.worktreeMissing ? '（目录已失效）' : ''}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          {deleteError && !showDelete && (
            <span
              className={branchError}
              role="alert"
              data-testid="project-delete-error"
              title="删除项目失败，项目仍在"
            >
              {'⚠'} 删除项目失败：{deleteError}
            </span>
          )}
          <button
            type="button"
            className={footerBtn}
            onClick={() => {
              setProjectsOpen(false)
              setShowAddProject(true)
            }}
            data-testid="project-dropdown-add"
          >
            {'\uFF0B'} 添加项目
          </button>
          <button
            type="button"
            className={footerBtn}
            style={{ color: 'var(--haze-color-danger)' }}
            onClick={() => {
              setDeleteError(null)
              setProjectsOpen(false)
              setShowDelete(true)
            }}
            data-testid="delete-project"
          >
            {'\u{1F5D1}'} 删除项目
          </button>
        </DropdownMenuContent>
      </DropdownMenu>

      {project.worktreeMissing ? (
        <>
          <span
            style={{ color: 'var(--haze-color-warning)', fontSize: 11 }}
            title="项目工作目录已失效（被删除或移动）。对话将无法执行工具。"
            data-testid="worktree-missing"
          >
            {'\u26A0'} 目录已失效
          </span>
          <button
            type="button"
            className={footerBtn}
            style={{ color: 'var(--haze-color-primary)', fontSize: 11, padding: '1px 8px' }}
            onClick={() => setShowRelocate(true)}
            data-testid="relocate-project-btn"
            title="目录被移动或重命名？输入新路径，会话与看板将整体迁移（看板不会丢失）"
          >
            重新定位
          </button>
        </>
      ) : null}

      {project.gitBranch ? (
        <span className={variant === 'inline' ? mobileHide : undefined}>
          <DropdownMenu open={branchesOpenCtrl} onOpenChange={setBranchesOpen}>
            <DropdownMenuTrigger className={triggerReset}>
              <span
                className={branchTag}
                data-testid="project-branch"
                title={
                  lastCommit
                    ? `${lastCommit.subject}\n${lastCommit.author} · ${lastCommit.date}${lastCommit.hash ? ` · ${lastCommit.hash}` : ''}`
                    : undefined
                }
              >
                <span data-testid="branch-dropdown-trigger">
                  {project.gitBranch}
                  <span className={caret}>{'\u25BE'}</span>
                </span>
              </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent className={menuPanel}>
              {branchesQ.isError ? (
                <span className={menuStatusError} role="alert" data-testid="branch-list-error">
                  {'⚠'} 分支列表加载失败：{messageOf(branchesQ.error)}
                </span>
              ) : branchesQ.isLoading ? (
                <span className={menuStatus} data-testid="branch-list-loading">
                  正在加载分支…
                </span>
              ) : (branchesQ.data?.branches ?? []).length === 0 ? (
                <span className={menuStatus} data-testid="branch-list-empty">
                  没有其它本地分支
                </span>
              ) : (
                branchesQ.data?.branches.map((b) => (
                  <DropdownMenuItem
                    key={b.name}
                    className={b.current ? menuItemActive : undefined}
                    disabled={b.current || checkoutMut.isPending}
                    onClick={() => {
                      if (!b.current) checkoutMut.mutate(b.name)
                    }}
                  >
                    <span className={itemWrap} data-testid={`branch-dropdown-item-${b.name}`}>
                      <span className={menuItemCheck}>{b.current ? '✓' : ''}</span>
                      <span className={menuItemSub}>{b.name}</span>
                      {b.lastSubject ? (
                        <span className={menuItemHint} title={b.lastSubject}>
                          {b.lastSubject}
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenuItem>
                ))
              )}
              {branchesQ.isError ? (
                <button
                  type="button"
                  className={footerBtn}
                  onClick={() => void branchesQ.refetch()}
                  disabled={branchesQ.isFetching}
                  data-testid="branch-list-retry"
                >
                  {branchesQ.isFetching ? '重试中…' : '重试'}
                </button>
              ) : null}
              <DropdownMenuSeparator />
              <NewBranchForm
                onCreate={(name) => createBranchMut.mutateAsync(name)}
                pending={createBranchMut.isPending}
                error={createBranchMut.error ? messageOf(createBranchMut.error) : null}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          {checkoutError ? (
            <span
              className={branchError}
              role="alert"
              data-testid="branch-checkout-error"
              title={`分支切换失败，仍在 ${project.gitBranch}`}
            >
              {'\u26A0'} 未能切到该分支：{checkoutError}
            </span>
          ) : null}
        </span>
      ) : null}

      {actions ? (
        <span className={variant === 'inline' ? `${actionsWrap} ${mobileHide}` : actionsWrap}>
          {actions}
        </span>
      ) : null}

      {showAddProject && (
        <AddProjectDialog
          onClose={() => setShowAddProject(false)}
          onCreated={(p) => {
            setShowAddProject(false)
            navigateTo(router, '/projects/:projectId', { params: { projectId: p.id } })
          }}
        />
      )}
      {showRelocate && (
        <RelocateProjectDialog
          project={project}
          onClose={() => setShowRelocate(false)}
          onRelocated={(p) => {
            navigateTo(router, '/projects/:projectId', { params: { projectId: p.id } })
          }}
        />
      )}
      {showDelete && (
        <DangerConfirmDialog
          open={true}
          title="删除项目"
          description={`将删除项目「${project.name ?? '未命名项目'}」。看板将永久删除；该项目的全部会话将移入回收站的「未归属项目」分组（60 天保留期，到期后宽限 7 天再自动清除），恢复时可选择重建原项目或归属到当前项目。若目录只是被移动或重命名，请改用「重新定位」以保留看板与会话归属。`}
          confirmWord={project.name ?? '未命名项目'}
          confirmLabel="删除项目"
          busy={deleteMut.isPending}
          error={deleteError}
          secondaryAction={{
            label: '导出看板并删除',
            onClick: () => void exportBoardAndDelete(),
            busy: exportBusy,
            disabled: deleteMut.isPending,
          }}
          onConfirm={() => {
            deleteMut.mutate(project.id)
          }}
          onClose={() => setShowDelete(false)}
        />
      )}
    </div>
  )
}

function NewBranchForm({
  onCreate,
  pending,
  error,
}: {
  onCreate: (name: string) => Promise<unknown>
  pending: boolean
  error: string | null
}) {
  const [name, setName] = useState('')

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed || pending) return
    try {
      await onCreate(trimmed)
      setName('')
    } catch {}
  }

  return (
    <div>
      <SyncedInput
        className={branchInput}
        placeholder="新分支名…"
        aria-label="新分支名"
        value={name}
        onChange={(v) => setName(v)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return
          if (e.key === 'Enter') void submit()
        }}
        data-testid="branch-new-input"
        disabled={pending}
      />
      {error ? (
        <div className={branchInputError} role="alert" data-testid="branch-create-error">
          {error}
        </div>
      ) : null}
    </div>
  )
}
