import { css } from '@linaria/core'
import { TypedLink, useMatched } from '@native-router/react'
import { useQuery } from '@tanstack/react-query'
import { Tooltip } from 'haze-ui'
import { CommitButton } from '@/components/CommitButton.js'
import { Logo } from '@/components/Logo.js'
import { ProjectIndicator } from '@/components/ProjectIndicator.js'
import { configQueryOptions } from '@/contexts/ConfigContext.js'
import type { AppPaths } from '@/routes.js'
import { currentProjectQueryOptions } from '@/services/project.js'
import { usageSummaryQueryOptions } from '@/services/usage.js'
import { MOBILE } from '@/styles/breakpoints.js'
import { formatCost, formatNumber } from '@/utils/format.js'
import { budgetStatus, monthTokenSum } from '@/utils/usage.js'

const bar = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  /* 不换行：换行会让 390px 常规手机视口的顶栏无故增高到 76px。
   * 极窄视口的溢出压力交给 nav 自身收缩+换行（见 nav），品牌区先吸收。 */
  min-height: 44px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  flex-shrink: 0;
`

const brandGroup = css`
  display: flex;
  align-items: center;
  gap: 8px;
  /* 允许收缩给右侧导航让位（窄屏防横向溢出）；项目名随之省略号截断 */
  min-width: 0;
`

const brand = css`
  display: inline-flex;
  align-items: center;
  color: var(--haze-color-text);
  text-decoration: none;
  /* WCAG 2.5.8 触达目标下限（顶栏由导航链接撑高，链接自身补齐 24px） */
  min-height: 24px;
  flex-shrink: 0;
`

const nav = css`
  display: flex;
  align-items: center;
  gap: 4px;
  /* 常规视口：导航不压缩、也不换行——换行会把 390px 手机视口的顶栏从
   * 44px 顶到 80px（实测 nav 折成两行 67px），比窄视口的横向滚动更常见。
   * 窄视口溢出压力由左侧品牌区（项目名省略号截断）吸收。 */
  flex-shrink: 0;
  min-width: 0;

  /* 极窄视口（≤383px，即 <384px）：收窄各链接横向内边距，把宽度让给左侧项目名。
   * 原阈值 239px 定得太晚——320px 视口实测 nav 仍占 207px，项目名被压到
   * 7px 宽（只剩「h」+ 图标），项目身份信息实际丢失；360/375px 这类
   * 常见机型同样只剩 4 个字。384px 起 nav 让位，390px 常规手机视口不受影响。 */
  @media (max-width: 383px) {
    gap: 2px;

    & > a {
      padding: 6px 5px;
      font-size: 12px;
    }
  }
`

const link = css`
  display: inline-flex;
  align-items: center;
  padding: 6px 10px;
  border-radius: 4px;
  font-size: 13px;
  color: var(--haze-color-text-secondary);
  text-decoration: none;
  min-height: auto;
  min-width: auto;
  cursor: pointer;
  &:hover {
    background: var(--haze-color-bg);
    color: var(--haze-color-text);
  }
`

const activeLink = css`
  background: var(--haze-color-bg);
  color: var(--haze-color-primary);
  font-weight: 600;
`

const costBadge = css`
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--haze-color-text-secondary);
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  text-decoration: none;
  white-space: nowrap;
  &:hover {
    border-color: var(--haze-color-text-secondary);
  }
`

const costPrefix = css`
  ${MOBILE} {
    display: none;
  }
`

const costNear = css`
  color: var(--haze-color-warning);
  border-color: color-mix(in srgb, var(--haze-color-warning) 55%, transparent);
`

const costOver = css`
  color: var(--haze-color-danger);
  border-color: color-mix(in srgb, var(--haze-color-danger) 55%, transparent);
  font-weight: 600;
`

function MonthCostBadge({ projectId }: { projectId?: string }) {
  const { data: configResp } = useQuery({ ...configQueryOptions(projectId), staleTime: 60_000 })
  const usage = configResp?.config?.usage
  const { data: summary, isError: usageFailed } = useQuery({
    ...usageSummaryQueryOptions(projectId),
    staleTime: 60_000,
    refetchInterval: 120_000,
  })
  const monthEntry = summary?.currentMonth
  const cost = monthEntry?.cost ?? 0
  const monthTokens = monthTokenSum(monthEntry)
  const { effectiveBudget, overBudget, nearBudget, effectiveTokenBudget, overTokenBudget } =
    budgetStatus({
      projectId,
      cost,
      monthTokens,
      monthlyBudgetUsd: usage?.monthlyBudgetUsd,
      globalMonthlyBudgetUsd: usage?.globalMonthlyBudgetUsd,
      monthlyTokenBudget: usage?.monthlyTokenBudget,
      globalMonthlyTokenBudget: usage?.globalMonthlyTokenBudget,
    })
  const overAny = overBudget || overTokenBudget
  const unknown = monthEntry?.unknownCostCalls ?? 0
  const tip = usageFailed
    ? '本月用量读取失败——不是 $0，这个数字不可信。点击前往设置查看用量与成本。'
    : `本月估算成本 ${formatCost(cost)}` +
      (effectiveBudget > 0
        ? `（${projectId ? '项目' : '全局'}预算 ${formatCost(effectiveBudget)}${overBudget ? '，已超支' : ''}）`
        : '') +
      (overTokenBudget
        ? `；token 用量 ${formatNumber(monthTokens)} 已超 ${formatNumber(effectiveTokenBudget)}`
        : '') +
      (unknown > 0 ? `；${unknown} 次调用价格未知按 $0 计` : '') +
      '。点击前往设置查看用量与成本。'
  const badgeClass = `${costBadge}${
    usageFailed ? ` ${costOver}` : overAny ? ` ${costOver}` : nearBudget ? ` ${costNear}` : ''
  }`
  const statusIcon = overAny || usageFailed ? '⚠ ' : nearBudget ? '▲ ' : ''
  const badgeText = usageFailed ? (
    <>
      {statusIcon}
      <span className={costPrefix}>本月 </span>
      用量不可用
    </>
  ) : (
    <>
      {statusIcon}
      <span className={costPrefix}>本月 </span>
      {formatCost(cost)}
    </>
  )
  return projectId ? (
    <Tooltip content={tip}>
      <TypedLink<AppPaths>
        to="/projects/:projectId/settings"
        params={{ projectId }}
        search={{ section: 'usage' }}
        className={badgeClass}
        data-testid="month-cost-badge"
      >
        {badgeText}
      </TypedLink>
    </Tooltip>
  ) : (
    <Tooltip content={tip}>
      <TypedLink<AppPaths>
        to="/settings"
        search={{ section: 'usage' }}
        className={badgeClass}
        data-testid="month-cost-badge"
      >
        {badgeText}
      </TypedLink>
    </Tooltip>
  )
}

export function TopBar() {
  const matchedCtx = useMatched()
  const routePath = matchedCtx?.matched[matchedCtx.matched.length - 1]?.route.path ?? ''
  const projectId = matchedCtx?.params.projectId
  const isSettings = routePath === '/settings' || routePath === '/projects/:projectId/settings'
  const isKanban = routePath === '/projects/:projectId/kanban'
  const sessionsActive = routePath === '/' || (projectId !== undefined && !isSettings && !isKanban)

  const { data: currentProject } = useQuery({
    ...currentProjectQueryOptions(),
    enabled: projectId === undefined,
  })
  const kanbanProjectId = projectId ?? currentProject?.id

  return (
    <header className={bar} data-testid="topbar">
      <div className={brandGroup}>
        <TypedLink<AppPaths> to="/" className={brand} title="c0de-agent 首页">
          <Logo wordmark={false} />
        </TypedLink>
        {projectId && (
          <ProjectIndicator
            projectId={projectId}
            variant="inline"
            actions={<CommitButton projectId={projectId} />}
          />
        )}
      </div>
      <nav className={nav}>
        <MonthCostBadge projectId={projectId} />
        {projectId ? (
          <TypedLink<AppPaths>
            to="/projects/:projectId"
            params={{ projectId }}
            className={`${link} ${sessionsActive ? activeLink : ''}`}
            data-active={sessionsActive || undefined}
            aria-current={sessionsActive ? 'page' : undefined}
          >
            会话
          </TypedLink>
        ) : (
          <TypedLink<AppPaths>
            to="/"
            className={`${link} ${sessionsActive ? activeLink : ''}`}
            data-active={sessionsActive || undefined}
            aria-current={sessionsActive ? 'page' : undefined}
          >
            会话
          </TypedLink>
        )}
        {kanbanProjectId ? (
          <TypedLink<AppPaths>
            to="/projects/:projectId/kanban"
            params={{ projectId: kanbanProjectId }}
            className={`${link} ${isKanban ? activeLink : ''}`}
            data-active={isKanban || undefined}
            aria-current={isKanban ? 'page' : undefined}
            data-testid="nav-kanban"
            title="项目级任务看板（与会话内的 agent 待办相互独立）"
          >
            项目看板
          </TypedLink>
        ) : (
          <TypedLink<AppPaths>
            to="/"
            className={`${link} ${isKanban ? activeLink : ''}`}
            data-active={isKanban || undefined}
            aria-current={isKanban ? 'page' : undefined}
            data-testid="nav-kanban"
            title="项目级任务看板（与会话内的 agent 待办相互独立）"
          >
            项目看板
          </TypedLink>
        )}
        {projectId ? (
          <TypedLink<AppPaths>
            to="/projects/:projectId/settings"
            params={{ projectId }}
            className={`${link} ${isSettings ? activeLink : ''}`}
            data-active={isSettings || undefined}
            aria-current={isSettings ? 'page' : undefined}
          >
            设置
          </TypedLink>
        ) : (
          <TypedLink<AppPaths>
            to="/settings"
            className={`${link} ${isSettings ? activeLink : ''}`}
            data-active={isSettings || undefined}
            aria-current={isSettings ? 'page' : undefined}
          >
            设置
          </TypedLink>
        )}
      </nav>
    </header>
  )
}
