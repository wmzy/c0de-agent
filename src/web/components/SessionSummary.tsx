import { css } from '@linaria/core'
import type { LLMSegment } from '@shared/types/agent.js'
import type { Message, Session } from '@shared/types/message.js'
import { aggregateSegmentUsage } from '@shared/usage.js'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import { Collapsible } from '@/components/Collapsible.js'
import { useMessages } from '@/hooks/useSession.js'
import { llmDetailsQueryOptions, sessionMetaQueryOptions } from '@/services/session.js'
import { messageOfOr } from '@/utils/errors.js'
import { formatCostUSD, formatDateTime, formatNumber } from '@/utils/format.js'

const wrap = css`
  border-bottom: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
`

const toggle = css`
  display: flex;
  width: 100%;
  align-items: center;
  gap: 6px;
  padding: 6px 16px;
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  text-align: left;

  &:hover {
    color: var(--haze-color-text);
  }
`

const grid = css`
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 2px 16px;
  padding: 4px 16px 10px;
  max-height: 40vh;
  overflow: auto;
`

const label = css`
  color: var(--haze-color-text-secondary);
`

const value = css`
  color: var(--haze-color-text);
  font-variant-numeric: tabular-nums;
  word-break: break-word;
`

const sessionTitle = css`
  grid-column: 1 / -1;
  font-weight: 600;
  color: var(--haze-color-text);
  font-size: 13px;
  margin-bottom: 2px;
`

const status = css`
  grid-column: 1 / -1;
  color: var(--haze-color-text-secondary);
`

const unavailable = css`
  color: var(--haze-color-text-secondary);
  font-style: italic;
`

const errorLine = css`
  grid-column: 1 / -1;
  color: var(--haze-color-danger);
  overflow-wrap: anywhere;
`

type Stats = {
  title: string
  messageCount: number
  userMessages: number
  assistantMessages: number
  provider?: string
  model?: string
  contextWindow?: number
  totalTokens: number
  usagePercent?: number
  inputTokens: number
  outputTokens: number
  cacheRead: number
  cost: number
  unknownCostCalls: number
  createdAt?: number
  updatedAt?: number
}

function computeStats(
  session: Session | undefined,
  messages: Message[] | undefined,
  segments: LLMSegment[],
): Stats {
  const msgs = messages ?? []
  const userMessages = msgs.filter((m) => m.role === 'user').length
  const assistantMessages = msgs.filter((m) => m.role === 'assistant').length
  const { inputTokens, outputTokens, cacheRead, cost, unknownCostCalls } =
    aggregateSegmentUsage(segments)
  const totalTokens = inputTokens + outputTokens + cacheRead
  const lastSeg = segments[segments.length - 1]
  const contextWindow = lastSeg?.contextWindow
  const usagePercent = contextWindow
    ? Math.min(100, Math.round((totalTokens / contextWindow) * 100))
    : undefined
  return {
    title: session?.title ?? '（未命名会话）',
    messageCount: msgs.length,
    userMessages,
    assistantMessages,
    provider: lastSeg?.provider,
    model: lastSeg?.model,
    contextWindow,
    totalTokens,
    usagePercent,
    inputTokens,
    outputTokens,
    cacheRead,
    cost,
    unknownCostCalls,
    createdAt: session?.createdAt,
    updatedAt: session?.updatedAt,
  }
}

function StatRow({ label: lab, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className={label}>{lab}</span>
      <span className={value}>{children}</span>
    </>
  )
}

function Unavailable() {
  return <span className={unavailable}>读不到</span>
}

function failureMessage(error: unknown): string {
  return messageOfOr(error, '无法读取本会话的统计来源。')
}

export function SessionSummary({ sessionId }: { sessionId: string }) {
  const {
    data: session,
    isLoading: sessionLoading,
    isError: sessionFailed,
    error: sessionError,
  } = useQuery({
    ...sessionMetaQueryOptions(sessionId),
    staleTime: 10_000,
  })
  const {
    data: messages,
    isLoading: messagesLoading,
    isError: messagesFailed,
    error: messagesError,
  } = useMessages(sessionId)
  const {
    data: segments,
    isLoading,
    isError: llmFailed,
    error: llmError,
  } = useQuery({
    ...llmDetailsQueryOptions(sessionId),
    staleTime: 10_000,
  })

  const messagesUnreadable = messagesFailed && messages === undefined
  const sessionUnreadable = sessionFailed && session === undefined

  const stats = useMemo(
    () => computeStats(session, messages, segments ?? []),
    [session, messages, segments],
  )

  return (
    <div className={wrap} data-testid="session-summary">
      <Collapsible
        header={<span>会话信息</span>}
        headerClassName={toggle}
        testId="session-summary-toggle"
        bodyClassName={grid}
        bodyTestId="session-summary-grid"
      >
        {isLoading || messagesLoading || sessionLoading ? (
          <span className={status}>加载中…</span>
        ) : (
          <>
            <span className={sessionTitle}>
              {sessionUnreadable ? <Unavailable /> : stats.title}
            </span>
            {llmFailed ? (
              <span className={errorLine} role="alert" data-testid="summary-llm-error">
                调用明细读取失败，下列用量与成本不可信（不是 0）：
                {failureMessage(llmError)}
              </span>
            ) : null}
            {messagesUnreadable ? (
              <span className={errorLine} role="alert" data-testid="summary-messages-error">
                消息列表读取失败，下列消息数不可信（不是 0）：
                {failureMessage(messagesError)}
              </span>
            ) : null}
            {sessionUnreadable ? (
              <span className={errorLine} role="alert" data-testid="summary-session-error">
                会话元信息读取失败，标题与时间不可信：
                {failureMessage(sessionError)}
              </span>
            ) : null}
            <StatRow label="消息数">
              {messagesUnreadable ? <Unavailable /> : formatNumber(stats.messageCount)}
            </StatRow>
            <StatRow label="提供商">
              {llmFailed ? <Unavailable /> : stats.provider ? stats.provider : '—'}
            </StatRow>
            <StatRow label="模型">
              {llmFailed ? <Unavailable /> : stats.model ? stats.model : '—'}
            </StatRow>
            <StatRow label="上下文限制">
              {llmFailed ? (
                <Unavailable />
              ) : stats.contextWindow ? (
                formatNumber(stats.contextWindow)
              ) : (
                '—'
              )}
            </StatRow>
            <StatRow label="总 token">
              {llmFailed ? <Unavailable /> : formatNumber(stats.totalTokens)}
            </StatRow>
            <StatRow label="使用率">
              {llmFailed ? (
                <Unavailable />
              ) : stats.usagePercent != null ? (
                `${stats.usagePercent}%`
              ) : (
                '—'
              )}
            </StatRow>
            <StatRow label="输入 token">
              {llmFailed ? <Unavailable /> : formatNumber(stats.inputTokens)}
            </StatRow>
            <StatRow label="输出 token">
              {llmFailed ? <Unavailable /> : formatNumber(stats.outputTokens)}
            </StatRow>
            <StatRow label="推理 token">{llmFailed ? <Unavailable /> : 0}</StatRow>
            <StatRow label="缓存 token（读/写）">
              {llmFailed ? <Unavailable /> : `${formatNumber(stats.cacheRead)} / 0`}
            </StatRow>
            <StatRow label="用户消息">
              {messagesUnreadable ? <Unavailable /> : formatNumber(stats.userMessages)}
            </StatRow>
            <StatRow label="助手消息">
              {messagesUnreadable ? <Unavailable /> : formatNumber(stats.assistantMessages)}
            </StatRow>
            <StatRow label="总成本（估算）">
              {llmFailed ? <Unavailable /> : formatCostUSD(stats.cost)}
            </StatRow>
            {!llmFailed && stats.unknownCostCalls > 0 && (
              <StatRow label="未估价调用">
                {formatNumber(stats.unknownCostCalls)} 次（按 $0 计）
              </StatRow>
            )}
            <StatRow label="创建时间">
              {sessionUnreadable ? (
                <Unavailable />
              ) : stats.createdAt ? (
                formatDateTime(stats.createdAt)
              ) : (
                '—'
              )}
            </StatRow>
            <StatRow label="最后活动">
              {sessionUnreadable ? (
                <Unavailable />
              ) : stats.updatedAt ? (
                formatDateTime(stats.updatedAt)
              ) : (
                '—'
              )}
            </StatRow>
            <span className={status} data-testid="summary-provenance">
              成本按配置价目估算，可能与账单略有差异；token 为服务端上报用量。总成本为
              「累计展示值」，可能含分支继承、跨机器导入的历史调用；计入预算护栏的「本机实际
              发生」用量见设置 →「用量与成本」面板。
            </span>
          </>
        )}
      </Collapsible>
    </div>
  )
}
