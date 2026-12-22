import { css } from '@linaria/core'
import { useQuery } from '@tanstack/react-query'
import { SyncedInput, SyncedSelect } from '@/components/SyncedControls.js'
import { ListErrorBox } from '@/components/settings/ListErrorBox.js'
import { field, fieldInput, hint, section, sectionTitle } from '@/components/settings/styles.js'
import type { UsageSummary } from '@/services/usage.js'
import { usageSummaryQueryOptions } from '@/services/usage.js'
import { messageOfOr } from '@/utils/errors.js'
import { formatCost, formatNumber, parseFiniteNumber } from '@/utils/format.js'
import { budgetStatus, monthTokenSum } from '@/utils/usage.js'

const rowGrid = css`
  display: grid;
  grid-template-columns: 1fr auto auto auto;
  gap: 4px 16px;
  font-size: 12px;
  padding: 2px 0;
  border-bottom: 1px solid var(--haze-color-border);

  & > span:nth-child(n + 2) {
    text-align: right;
    color: var(--haze-color-text-secondary);
    font-variant-numeric: tabular-nums;
  }
`

const headRow = css`
  ${rowGrid};
  color: var(--haze-color-text-secondary);
  font-weight: 600;
  border-bottom: none;
`

const budgetWarn = css`
  color: var(--haze-color-warning);
  font-size: 12px;
  margin-top: 6px;
`

function currentMonthCost(summary: UsageSummary | undefined): number {
  return summary?.currentMonth?.cost ?? 0
}

function UsagePanel({
  budget,
  budgetAction,
  globalBudget,
  tokenBudget,
  globalTokenBudget,
  tokenBudgetAction,
  onBudgetChange,
  onBudgetActionChange,
  onGlobalBudgetChange,
  onTokenBudgetChange,
  onGlobalTokenBudgetChange,
  onTokenBudgetActionChange,
  projectId,
  scope,
}: {
  budget: number
  budgetAction?: string
  globalBudget?: number
  tokenBudget?: number
  globalTokenBudget?: number
  tokenBudgetAction?: string
  onBudgetChange: (v: number) => void
  onBudgetActionChange: (v: 'warn' | 'pause' | 'abort') => void
  onGlobalBudgetChange?: (v: number) => void
  onTokenBudgetChange?: (v: number) => void
  onGlobalTokenBudgetChange?: (v: number) => void
  onTokenBudgetActionChange?: (v: 'warn' | 'pause' | 'abort') => void
  projectId?: string
  scope: 'global' | 'project'
}) {
  const {
    data: summary,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    ...usageSummaryQueryOptions(projectId),
    staleTime: 30_000,
  })

  const monthCost = currentMonthCost(summary)
  const panelScope: 'global' | 'project' = projectId ? 'project' : 'global'
  const scopeLocked = scope !== panelScope
  const monthTokens = monthTokenSum(summary?.currentMonth)
  const { effectiveBudget, overBudget, nearBudget, effectiveTokenBudget, overTokenBudget } =
    budgetStatus({
      projectId,
      cost: monthCost,
      monthTokens,
      monthlyBudgetUsd: budget,
      globalMonthlyBudgetUsd: globalBudget,
      monthlyTokenBudget: tokenBudget,
      globalMonthlyTokenBudget: globalTokenBudget,
    })
  const tokenAction = (() => {
    const v = (tokenBudgetAction ?? budgetAction) as string | undefined
    return v === 'pause' || v === 'abort' ? v : 'warn'
  })()
  const unknownCostTotal = summary?.totals.unknownCostCalls ?? 0
  const unknownMonth = summary?.byMonth.find((m) => m.month === '未知')
  const unassigned = summary?.unassigned

  return (
    <div className={section} id="usage" data-testid="usage-panel">
      <h2 className={sectionTitle}>用量与成本</h2>
      <div className={hint}>
        统计本项目全部会话（含回收站内已删除会话）的 LLM 调用；成本按 provider 价目估算
        {summary ? `（价目版本 ${summary.priceCatalogVersion}，实际费用以账单为准）` : ''}。
        成本是账本：会话彻底删除后已发生花费仍计入。本面板为「本机实际发生」口径——从其他机器
        导入的会话、以及分支「继承」的历史成本仅是会话信息面板里的展示值，不写入本账本、
        也不参与预算护栏与预算告警判定。预算护栏与用量统计均为本机口径：多台设备各自独立
        累计与判定。
      </div>
      {projectId ? (
        <label className={field}>
          <span>月度成本预算（USD，0 = 不限制）</span>
          <SyncedInput
            className={fieldInput}
            type="number"
            min={0}
            step="0.5"
            value={String(budget)}
            disabled={scopeLocked}
            onChange={(v) => onBudgetChange(Math.max(0, parseFiniteNumber(v, budget)))}
            data-testid="usage-project-budget"
          />
        </label>
      ) : (
        <label className={field}>
          <span>全局月度预算（USD，0 = 不限制；所有项目 + 未归属调用聚合，兜底护栏）</span>
          <SyncedInput
            className={fieldInput}
            type="number"
            min={0}
            step="0.5"
            value={String(globalBudget ?? 0)}
            disabled={scopeLocked}
            onChange={(v) =>
              onGlobalBudgetChange?.(Math.max(0, parseFiniteNumber(v, globalBudget ?? 0)))
            }
            data-testid="usage-global-budget"
          />
        </label>
      )}
      {projectId ? (
        <label className={field}>
          <span>月度 token 预算（input+output+cacheRead，0 = 不限制；兜底价格未知的调用）</span>
          <SyncedInput
            className={fieldInput}
            type="number"
            min={0}
            step="1000"
            value={String(tokenBudget ?? 0)}
            disabled={scopeLocked}
            onChange={(v) =>
              onTokenBudgetChange?.(Math.max(0, parseFiniteNumber(v, tokenBudget ?? 0)))
            }
            data-testid="usage-token-budget"
          />
        </label>
      ) : (
        <label className={field}>
          <span>全局月度 token 预算（input+output+cacheRead，0 = 不限制）</span>
          <SyncedInput
            className={fieldInput}
            type="number"
            min={0}
            step="1000"
            value={String(globalTokenBudget ?? 0)}
            disabled={scopeLocked}
            onChange={(v) =>
              onGlobalTokenBudgetChange?.(Math.max(0, parseFiniteNumber(v, globalTokenBudget ?? 0)))
            }
            data-testid="usage-global-token-budget"
          />
        </label>
      )}
      {scopeLocked && (
        <div className={hint} data-testid="usage-scope-hint">
          {panelScope === 'global'
            ? '全局口径预算仅在「全局」作用域生效：请在顶部把作用域切到「全局配置」后再修改（项目作用域提交这些键会被服务端拒绝，整次保存都会失败）。'
            : '项目预算写在项目配置里：请在顶部把作用域切到「项目配置」后再修改（写进全局配置会变成所有项目的预算）。'}
        </div>
      )}
      {projectId && (globalBudget ?? 0) > 0 && (
        <div className={hint}>
          另有全局预算 {formatCost(globalBudget ?? 0)} 兜底（所有项目聚合）。
        </div>
      )}
      {effectiveBudget === 0 && effectiveTokenBudget === 0 && (
        <div className={hint} data-testid="usage-no-budget-hint">
          当前未设置任何月度预算（0 = 不限制）：agent 连续运行时不会有成本告警或拦截。 建议设置
          {projectId ? '项目' : '全局'}月度成本预算（可另加 token 预算兜底价格未知的调用），启用 80%
          与超支两级告警。
        </div>
      )}
      {effectiveBudget > 0 && (
        <label className={field}>
          <span>超支动作</span>
          <SyncedSelect
            className={fieldInput}
            value={budgetAction === 'pause' || budgetAction === 'abort' ? budgetAction : 'warn'}
            onValuesChange={(v) => onBudgetActionChange(v as 'warn' | 'pause' | 'abort')}
            data-testid="usage-budget-action"
          >
            <option value="warn">仅告警（顶栏徽标变红，对话继续）</option>
            <option value="pause">暂停对话（新一轮回复前暂停，点「恢复」继续）</option>
            <option value="abort">中止对话（撞线即硬停，无「恢复」，需重新发送消息）</option>
          </SyncedSelect>
        </label>
      )}
      {effectiveTokenBudget > 0 && (
        <label className={field}>
          <span>token 预算超支动作（独立于金额预算）</span>
          <SyncedSelect
            className={fieldInput}
            value={tokenAction}
            onValuesChange={(v) => onTokenBudgetActionChange?.(v as 'warn' | 'pause' | 'abort')}
            data-testid="usage-token-budget-action"
          >
            <option value="warn">仅告警（顶栏徽标变红，对话继续）</option>
            <option value="pause">暂停对话（新一轮回复前暂停，点「恢复」继续）</option>
            <option value="abort">中止对话（撞线即硬停，无「恢复」，需重新发送消息）</option>
          </SyncedSelect>
        </label>
      )}
      {overBudget && (
        <div className={budgetWarn} data-testid="usage-budget-warning">
          ⚠ 本月成本 {formatCost(monthCost)} 已超过{projectId ? '项目' : '全局'}预算{' '}
          {formatCost(effectiveBudget)}
        </div>
      )}
      {!overBudget && nearBudget && effectiveBudget > 0 && (
        <div className={budgetWarn} data-testid="usage-budget-near">
          ▲ 本月成本已达预算的 80%（{formatCost(monthCost)} / {formatCost(effectiveBudget)}）
        </div>
      )}
      {overTokenBudget && (
        <div className={budgetWarn} data-testid="usage-token-budget-warning">
          ⚠ 本月 token 用量 {formatNumber(monthTokens)} 已超过{projectId ? '项目' : '全局'} token
          预算 {formatNumber(effectiveTokenBudget)}
          {tokenAction === 'warn'
            ? '（当前 token 预算动作为「仅告警」，对话继续）'
            : tokenAction === 'abort'
              ? '（当前 token 预算动作为「中止对话」，撞线已硬停，需重新发送消息）'
              : ''}
        </div>
      )}
      {effectiveTokenBudget > 0 && tokenAction === 'warn' && (
        <div className={hint} data-testid="usage-token-budget-hint">
          token
          预算在「仅告警」模式下超支仅提示、不暂停；设为「暂停对话」或「中止对话」才会在超支时硬性拦截。
        </div>
      )}
      {unknownCostTotal > 0 && (
        <div className={budgetWarn} data-testid="usage-unknown-cost-warning">
          ⚠ {unknownCostTotal} 次调用价格未知（自建网关/未登记模型），按 $0
          计入——实际成本可能高于显示值。
          {effectiveBudget > 0 && effectiveTokenBudget === 0 && (
            <>
              {' '}
              你已设金额预算但未设 token 预算：价格未知的调用金额恒为 $0，金额护栏拦不住，
              建议设置上方 token 预算兜底。
            </>
          )}
        </div>
      )}
      {isError ? (
        <ListErrorBox
          variant="stacked"
          title="用量读取失败"
          lines={[
            messageOfOr(error, '无法读取用量与成本。'),
            '下列统计不可信：读不到不等于 $0，本月可能已经有花费。',
          ]}
          testId="usage-load-error"
          onRetry={() => void refetch()}
          retrying={isLoading}
          retryTestId="usage-retry"
        />
      ) : null}
      {summary ? (
        <>
          {unknownMonth && unknownMonth.calls > 0 && (
            <div className={hint}>
              另有 {unknownMonth.calls} 次无时间戳调用（合计 {formatCost(unknownMonth.cost)}
              ）未计入本月预算比较。
            </div>
          )}
          <div className={headRow}>
            <span>月度</span>
            <span>调用</span>
            <span>Token</span>
            <span>成本</span>
          </div>
          {summary.byMonth.map((m) => (
            <div className={rowGrid} key={m.month}>
              <span>{m.month === '未知' ? '（无时间戳）' : m.month}</span>
              <span>{m.calls}</span>
              <span>{formatNumber(m.inputTokens + m.outputTokens + m.cacheRead)}</span>
              <span>{formatCost(m.cost)}</span>
            </div>
          ))}
          {!projectId && unassigned && unassigned.calls > 0 && (
            <div className={rowGrid} data-testid="usage-unassigned">
              <span title="未归属任何项目的调用（CLI 未绑定会话/孤儿会话），不计入任何项目预算">
                ⚠ 未归属项目
              </span>
              <span>{unassigned.calls}</span>
              <span>
                {formatNumber(
                  unassigned.inputTokens + unassigned.outputTokens + unassigned.cacheRead,
                )}
              </span>
              <span>{formatCost(unassigned.cost)}</span>
            </div>
          )}
          <div className={headRow} style={{ marginTop: 10 }}>
            <span>模型</span>
            <span>调用</span>
            <span>Token</span>
            <span>成本</span>
          </div>
          {summary.byModel.map((m) => (
            <div className={rowGrid} key={m.model}>
              <span title={m.model}>{m.model}</span>
              <span>{m.calls}</span>
              <span>{formatNumber(m.inputTokens + m.outputTokens + m.cacheRead)}</span>
              <span>{formatCost(m.cost)}</span>
            </div>
          ))}
          <div className={rowGrid} style={{ fontWeight: 600 }}>
            <span>累计</span>
            <span>{summary.totals.calls}</span>
            <span>
              {formatNumber(
                summary.totals.inputTokens + summary.totals.outputTokens + summary.totals.cacheRead,
              )}
            </span>
            <span>{formatCost(summary.totals.cost)}</span>
          </div>
        </>
      ) : null}
      {!summary && !isError && isLoading ? (
        <div className={hint} data-testid="usage-loading">
          正在读取用量与成本…
        </div>
      ) : null}
    </div>
  )
}

export { UsagePanel }
