import { css } from '@linaria/core'
import { Button } from 'haze-ui'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  TouchEvent as ReactTouchEvent,
  WheelEvent as ReactWheelEvent,
} from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StreamingIndicator } from '@/components/StreamingIndicator.js'
import { StickyUserMessage } from '@/components/session/StickyUserMessage.js'
import { TimelineChat } from '@/components/session/TimelineChat.js'
import {
  isEmptyMessage,
  type TimelineRow,
  userMessageText,
} from '@/components/session/utils/timeline.js'
import { Composer, type SendPayload } from '@/composer/Composer.js'
import type { ImagePart, Prompt } from '@/composer/types.js'
import { useConfig } from '@/contexts/ConfigContext.js'
import { useIdleRecap } from '@/hooks/useIdleRecap.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import type { AgentListItem } from '@/services/agent.js'
import {
  broadcastModeChange,
  type PermissionMode,
  permissionAPI,
  type SessionMode,
  subscribeModeChange,
} from '@/services/permission.js'
import { MOBILE } from '@/styles/breakpoints.js'
import { disabledCss, ellipsisCss } from '@/styles/shared.js'
import { messageOf } from '@/utils/errors.js'
import { formatTokenCount } from '@/utils/format.js'
import { interruptBanner } from '@/views/_shared/bannerStyles.js'
import { TableView } from '@/views/TableView.js'

const recapRow = css`
  margin: 4px 0;
  padding: 0 2px;
  font-size: 12px;
  font-style: italic;
  color: var(--haze-color-text-muted, var(--haze-color-text-secondary));
  user-select: none;
`

export type { SendPayload }

type ChatProps = {
  timeline: TimelineRow[]
  isStreaming: boolean
  creating?: boolean
  usage: { input: number; output: number } | null
  error?: string | null
  pendingPermission: { toolCallId: string; tool: string; input: unknown } | null
  queuedCount?: number
  onSend: (payload: SendPayload) => boolean | undefined | Promise<boolean | undefined>
  restoreDraft?: { prompt: Prompt; images: ImagePart[] } | null
  onAbort: () => void
  onConfirm: (toolCallId: string, approved: boolean, alwaysAllow?: boolean) => void
  onRetry?: () => void
  retryPending?: boolean
  onPause?: () => void
  onResume?: () => void
  onSteer?: (message: string) => boolean | undefined | Promise<boolean | undefined>
  paused?: boolean
  controlError?: string | null
  abortError?: string | null
  supportsVision?: boolean
  modelBar?: ReactNode
  toolToggle?: ReactNode
  topPanel?: ReactNode
  bottomPanel?: ReactNode
  projectId?: string
  sessionId?: string
  agents?: AgentListItem[]
  emptyState?: ReactNode
  terminalToggle?: { open: boolean; onToggle: () => void }
  permissionTimeout?: {
    toolCallId: string
    tool: string
    input: unknown
    timeoutAction: 'pause' | 'deny'
  } | null
  onReopenPermission?: () => void
  onDenyTimedOutPermission?: () => void
  workflowProgress?: { message: string; detail?: unknown } | null
}

const column = css`
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
`

const topBar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
`

const topSpacer = css`
  flex: 1;
`

const topStatus = css`
  ${ellipsisCss}
  color: var(--haze-color-text-secondary);
`

const errorBanner = css`
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 12px;
  border-bottom: 1px solid
    color-mix(in srgb, var(--haze-color-danger) 45%, transparent);
  background: color-mix(in srgb, var(--haze-color-danger) 10%, transparent);
  font-size: 12px;
  line-height: 1.5;
  color: var(--haze-color-danger);
`

const errorBannerText = css`
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
`

const ctlBtn = css`
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  padding: 3px 8px;
  border-radius: 4px;
  font-size: 12px;
  /* 覆盖全局按钮 44px 最小尺寸：保持顶栏单行紧凑，触屏热区仍达 32px */
  min-height: 32px;
  min-width: auto;

  &:hover:not(:disabled) {
    color: var(--haze-color-text);
    background: color-mix(in srgb, var(--haze-color-text) 8%, transparent);
  }

  /* 在途禁用态（重发等待 /messages 往返等）：必须有可辨识的视觉差异，
     否则按钮看起来仍可点，用户会反复点击并以为应用卡住 */
  ${disabledCss}

  /* 面板开关态（终端）：与「恢复」等一次性动作按钮区分——它是常驻开关 */
  &[aria-pressed='true'] {
    color: var(--haze-color-primary);
    background: color-mix(in srgb, var(--haze-color-primary) 12%, transparent);
  }
`

const ctlDanger = css`
  color: var(--haze-color-danger);
  &:hover:not(:disabled) {
    color: var(--haze-color-danger);
    background: color-mix(in srgb, var(--haze-color-danger) 10%, transparent);
  }
`

const viewSwitch = css`
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  padding: 2px;
  border: none;
  border-radius: 6px;
  background: var(--haze-color-bg);

  & > button {
    border: none;
    background: transparent;
    color: var(--haze-color-text-secondary);
    /* WCAG 2.5.8 触达目标下限 24px（12px 字 ≈ lh15 + 上下 padding 各 5） */
    padding: 5px 12px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 12px;

    &:hover {
      color: var(--haze-color-text);
    }

    &[aria-pressed='true'] {
      background: var(--haze-color-bg-subtle);
      color: var(--haze-color-primary);
      font-weight: 600;
    }
  }
`

const viewJsonLink = css`
  border: none;
  background: none;
  padding: 3px 6px;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  text-decoration: underline dotted;
  text-underline-offset: 3px;
  border-radius: 4px;
  cursor: pointer;
  &:hover {
    color: var(--haze-color-primary);
  }
  &[aria-pressed='true'] {
    color: var(--haze-color-primary);
    font-weight: 600;
  }
`

const stream = css`
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 16px;
  overflow-y: auto;
`

const BOTTOM_THRESHOLD = 32

const TOUCH_SCROLL_SLOP = 6

const jumpBtn = css`
  position: sticky;
  bottom: 0;
  align-self: flex-end;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  margin-bottom: 8px;
  padding: 5px 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 999px;
  background: var(--haze-color-bg);
  box-shadow: var(--haze-shadow-md);
  color: var(--haze-color-text);
  font-size: 12px;
  cursor: pointer;

  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

const wfProgressBanner = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 16px;
  border-bottom: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg);
  font-size: 12px;
  color: var(--haze-color-text-secondary);
`

const wfProgressDot = css`
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--haze-color-primary);
  flex-shrink: 0;
  animation: wfProgressPulse 1.4s ease-in-out infinite;
  @keyframes wfProgressPulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.25;
    }
  }
`

const wfProgressText = css`
  ${ellipsisCss}
`

const footerBar = css`
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 4px 12px;
  border-top: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg-subtle);
  font-size: 12px;
`

const footerBarAuto = css`
  border-top: 2px solid color-mix(in srgb, var(--haze-color-warning) 55%, transparent);
`

const footerLeft = css`
  display: flex;
  align-items: center;
  gap: 8px;
  /* flex-basis 320px ≈ agent + Provider + Model 的舒适宽度。footerBar 本身
     是 flex-wrap:wrap：底栏放不下「模型控件 + 授权区」时，footerRight 整体
     换到下一行，而不是两者在同一行里互相挤压——挤压会把 Provider/Model
     压到内容宽度以下，标签互相重叠（实测重叠 3px，读作「ProvideModel」），
     Provider 下拉只剩 38px 无法辨认。
     宽度够时（实测宽栏 1138px）仍是单行，行为与此前一致。 */
  flex: 1 1 320px;
  min-width: 0;
  /* 换行不按视口宽度判定，而是**始终**允许：底栏的可用宽度由会话列决定，
   * 与视口宽度无关——1440px 视口下打开文件预览，会话列被压到 636px。
   * 控件自身也不允许超出容器，避免被 main 的 overflow:hidden 裁掉。 */
  flex-wrap: wrap;
  & select,
  & input {
    max-width: 100%;
  }
`

const footerRight = css`
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  /* 授权区保持内容宽度、不与模型控件争抢同一行：放不下时由 footerBar 的
   * flex-wrap 把整块换到下一行（footerLeft 已是 flex:1 1 320px，会先占满
   * 自己那一行）。此前 footerLeft 是 flex:1（basis 0）而本块 margin-left:auto
   * 且 flex-shrink:0——实测窄栏下本块硬占 406px、把 footerLeft 挤到 198px，
   * Provider/Model 被压到标签叠字。 */
  flex-shrink: 0;
  min-width: 0;
  flex-wrap: wrap;
  ${MOBILE} {
    /* 窄屏：授权开关与警示 pill 独占整行（flex-basis 强制换行，与 footerLeft 不再共享行宽），
     * pill 允许截断不撑破容器 */
    flex-basis: 100%;
    margin-left: 0;
    max-width: 100%;
  }
`

const modeToggle = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  cursor: pointer;
  user-select: none;
  /* label 不受全局 44px 按钮约束，显式保证 ≥32px 紧凑触控热区下限（自动授权开关，触控安全关键） */
  min-height: 32px;
`

const modeHint = css`
  color: var(--haze-color-text-secondary);
  ${MOBILE} {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
`

const modeWarn = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--haze-color-warning) 45%, transparent);
  background: color-mix(in srgb, var(--haze-color-warning) 10%, transparent);
  color: var(--haze-color-warning);
  font-weight: 600;
  /* 窄屏换行后允许文本截断，不横向撑破底栏 */
  max-width: 100%;
  ${ellipsisCss}
`

const allowChips = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
`

const allowChip = css`
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--haze-color-border);
  background: var(--haze-color-bg);
  color: var(--haze-color-text-secondary);
  font-size: 11px;
  white-space: nowrap;
`

const chipRemove = css`
  border: none;
  background: transparent;
  color: var(--haze-color-text-secondary);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  padding: 0 2px;
  min-height: auto;
  min-width: auto;
  &:hover {
    color: var(--haze-color-danger);
  }
`

const modeError = css`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--haze-color-danger, #e5484d);
`

const modeErrorRetry = css`
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: var(--haze-color-bg);
  color: inherit;
  cursor: pointer;
  font-size: 11px;
  padding: 0 6px;
  min-height: auto;
  min-width: auto;
`

export function Chat({
  timeline,
  isStreaming,
  creating = false,
  usage,
  error,
  pendingPermission,
  queuedCount = 0,
  permissionTimeout,
  onReopenPermission,
  onDenyTimedOutPermission,
  workflowProgress,
  onSend,
  restoreDraft,
  onAbort,
  onConfirm,
  onRetry,
  retryPending,
  onPause,
  onResume,
  onSteer,
  paused = false,
  controlError = null,
  abortError = null,
  modelBar,
  toolToggle,
  topPanel,
  bottomPanel,
  supportsVision = true,
  projectId,
  sessionId,
  agents = [],
  emptyState,
  terminalToggle,
}: ChatProps) {
  const streamRef = useRef<HTMLDivElement>(null)
  const { config } = useConfig(projectId ?? undefined)
  const assist = config?.assist
  const [composerEmpty, setComposerEmpty] = useState(true)
  const { recap } = useIdleRecap({
    sessionId: sessionId ?? undefined,
    enabled: !!assist?.recapEnabled,
    idleSeconds: assist?.recapIdleSeconds ?? 240,
    isStreaming,
    hasMessages: timeline.length > 0,
    composerEmpty,
  })
  const followingRef = useRef(true)
  const [following, setFollowing] = useState(true)
  const touchYRef = useRef<number | null>(null)

  const setFollowingState = useCallback((next: boolean) => {
    followingRef.current = next
    setFollowing((prev) => (prev === next ? prev : next))
  }, [])

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const el = streamRef.current
      if (!el) return
      setFollowingState(true)
      el.scrollTo({ top: el.scrollHeight, behavior })
    },
    [setFollowingState],
  )

  const handleStreamScroll = useCallback(() => {
    const el = streamRef.current
    if (!el) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD) {
      setFollowingState(true)
    }
  }, [setFollowingState])

  const stopFollowing = useCallback(() => setFollowingState(false), [setFollowingState])
  const stickyUserMessages = useMemo(
    () =>
      timeline
        .filter(
          (r): r is Extract<TimelineRow, { kind: 'message' }> =>
            r.kind === 'message' && r.message.role === 'user' && !isEmptyMessage(r.message),
        )
        .map((r) => ({ id: r.message.id, text: userMessageText(r.message) })),
    [timeline],
  )
  const [viewMode, setViewMode] = useState<'chat' | 'table' | 'json'>('chat')
  // biome-ignore lint/correctness/useExhaustiveDependencies: 会话/视图切换是重定位的触发条件，不参与计算
  useEffect(() => {
    scrollToBottom('auto')
  }, [sessionId, viewMode, scrollToBottom])
  // biome-ignore lint/correctness/useExhaustiveDependencies: timeline 引用变化即内容增长（流式增量不改行数）
  useEffect(() => {
    if (viewMode === 'table') return
    if (!followingRef.current) return
    scrollToBottom('auto')
  }, [timeline, viewMode, scrollToBottom])

  const handleStreamWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (e.deltaY < 0) stopFollowing()
  }
  const handleStreamTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    touchYRef.current = e.touches[0]?.clientY ?? null
  }
  const handleStreamTouchMove = (e: ReactTouchEvent<HTMLDivElement>) => {
    const start = touchYRef.current
    const y = e.touches[0]?.clientY
    if (start === null || y === undefined) return
    if (y > start + TOUCH_SCROLL_SLOP) stopFollowing()
  }
  const handleStreamKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home') stopFollowing()
  }
  const handleStreamMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    const el = streamRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (e.clientX >= rect.left + el.clientWidth) stopFollowing()
  }

  const [permissionMode, setPermissionMode] = useState<PermissionMode>('default')
  const [alwaysAllow, setAlwaysAllow] = useState<string[]>([])
  const [permissionLoadError, setPermissionLoadError] = useState<string | null>(null)
  const [alwaysAllowError, setAlwaysAllowError] = useState<string | null>(null)
  const [permissionModeError, setPermissionModeError] = useState<string | null>(null)
  const [permissionModeTarget, setPermissionModeTarget] = useState<PermissionMode | null>(null)
  const [permissionModeSaving, setPermissionModeSaving] = useState<PermissionMode | null>(null)
  const [sessionMode, setSessionMode] = useState<SessionMode>('normal')
  const [planModeSaving, setPlanModeSaving] = useState(false)
  const [planModeError, setPlanModeError] = useState<string | null>(null)
  const permissionGuard = useScopeGuard()
  const loadPermissionMode = useCallback(() => {
    const gen = permissionGuard.token()
    permissionAPI
      .getMode(sessionId)
      .then((res) => {
        if (permissionGuard.stale(gen)) return
        setPermissionMode(res.mode)
        setSessionMode(res.sessionMode === 'plan' ? 'plan' : 'normal')
        if (Array.isArray(res.alwaysAllow)) setAlwaysAllow(res.alwaysAllow)
        setPermissionLoadError(null)
      })
      .catch((e: unknown) => {
        if (permissionGuard.stale(gen)) return
        setPermissionLoadError(messageOf(e))
      })
  }, [sessionId, permissionGuard.token, permissionGuard.stale])
  useEffect(() => {
    setPermissionMode('default')
    setAlwaysAllow([])
    setPermissionLoadError(null)
    setAlwaysAllowError(null)
    setPermissionModeError(null)
    setPermissionModeTarget(null)
    setPermissionModeSaving(null)
    setSessionMode('normal')
    setPlanModeSaving(false)
    setPlanModeError(null)
    loadPermissionMode()
    const unsubscribe = subscribeModeChange(sessionId ?? null, setPermissionMode)
    return () => {
      permissionGuard.invalidate()
      unsubscribe()
    }
  }, [sessionId, loadPermissionMode, permissionGuard.invalidate])
  const applyPermissionMode = (next: PermissionMode) => {
    permissionGuard.invalidate()
    const gen = permissionGuard.token()
    setPermissionModeError(null)
    setPermissionModeTarget(null)
    setPermissionModeSaving(next)
    setPermissionMode(next)
    return permissionAPI
      .setMode(next, sessionId)
      .then(() => {
        if (permissionGuard.stale(gen)) return
        setPermissionModeSaving(null)
        broadcastModeChange({ sessionId: sessionId ?? null, mode: next })
      })
      .catch((e: unknown) => {
        if (permissionGuard.stale(gen)) return
        setPermissionModeSaving(null)
        setPermissionModeTarget(next)
        setPermissionModeError(messageOf(e))
        permissionAPI
          .getMode(sessionId)
          .then((res) => {
            if (permissionGuard.stale(gen)) return
            setPermissionMode(res.mode)
          })
          .catch(() => {
            if (permissionGuard.stale(gen)) return
            setPermissionMode(permissionMode)
          })
      })
  }
  const togglePermissionMode = () => {
    void applyPermissionMode(permissionMode === 'auto' ? 'default' : 'auto')
  }
  const togglePlanMode = () => {
    if (!sessionId || planModeSaving) return
    const next: SessionMode = sessionMode === 'plan' ? 'normal' : 'plan'
    const previous = sessionMode
    const gen = permissionGuard.token()
    setPlanModeError(null)
    setPlanModeSaving(true)
    setSessionMode(next)
    void permissionAPI
      .setSessionMode(next, sessionId)
      .then((res) => {
        if (permissionGuard.stale(gen)) return
        setSessionMode(res.sessionMode === 'plan' ? 'plan' : 'normal')
        setPlanModeSaving(false)
      })
      .catch((e: unknown) => {
        if (permissionGuard.stale(gen)) return
        setPlanModeSaving(false)
        setSessionMode(previous)
        setPlanModeError(messageOf(e))
      })
  }
  const handleSend = (payload: SendPayload) => {
    scrollToBottom('smooth')
    return onSend(payload)
  }
  const removeAlwaysAllow = (tool: string) => {
    if (!sessionId) return
    const gen = permissionGuard.token()
    permissionAPI
      .removeAlwaysAllow(tool, sessionId)
      .then((res) => {
        if (permissionGuard.stale(gen)) return
        setAlwaysAllow(res.alwaysAllow)
        setAlwaysAllowError(null)
      })
      .catch((e: unknown) => {
        if (permissionGuard.stale(gen)) return
        setAlwaysAllowError(messageOf(e))
      })
  }

  return (
    <div className={column}>
      <div className={topBar} data-testid="view-bar">
        <section className={viewSwitch} aria-label="视图模式">
          <Button
            aria-pressed={viewMode === 'chat'}
            variant="outline"
            onClick={() => setViewMode('chat')}
            data-testid="view-chat"
          >
            聊天
          </Button>
          <Button
            aria-pressed={viewMode === 'table'}
            variant="outline"
            onClick={() => setViewMode('table')}
            data-testid="view-table"
          >
            表格
          </Button>
        </section>
        <div className={topSpacer} />
        {!error && usage ? (
          <span className={topStatus}>
            {`${formatTokenCount(usage.input)} → ${formatTokenCount(usage.output)} tokens`}
          </span>
        ) : null}
        {isStreaming && !paused ? (
          <button onClick={onPause} type="button" className={ctlBtn} data-testid="pause">
            暂停
          </button>
        ) : null}
        {isStreaming && paused ? (
          <button onClick={onResume} type="button" className={ctlBtn} data-testid="resume">
            恢复
          </button>
        ) : null}
        {isStreaming ? (
          <button
            onClick={onAbort}
            type="button"
            className={`${ctlBtn} ${ctlDanger}`}
            data-testid="abort"
          >
            中止
          </button>
        ) : null}
        {terminalToggle ? (
          <button
            type="button"
            className={ctlBtn}
            aria-pressed={terminalToggle.open}
            onClick={terminalToggle.onToggle}
            data-testid="toggle-terminal"
            title="终端面板（Ctrl+`）"
          >
            终端
          </button>
        ) : null}
        <button
          type="button"
          className={viewJsonLink}
          aria-pressed={viewMode === 'json'}
          onClick={() => setViewMode('json')}
          data-testid="view-json"
          title="调试视图：完整时间线的原始 JSON"
        >
          原始 JSON
        </button>
      </div>
      {controlError ? (
        <div className={errorBanner} data-testid="control-error" role="alert">
          <span className={errorBannerText}>{controlError}</span>
        </div>
      ) : null}
      {abortError ? (
        <div className={errorBanner} data-testid="abort-error" role="alert">
          <span className={errorBannerText}>{abortError}</span>
          <button
            type="button"
            className={ctlBtn}
            onClick={onAbort}
            data-testid="abort-retry"
            title="再次请求后端终止这次运行"
          >
            重新终止
          </button>
        </div>
      ) : null}
      {error ? (
        <div className={errorBanner} data-testid="send-error" role="alert">
          <span className={errorBannerText}>{error}</span>
          {!isStreaming && !creating && onRetry ? (
            <button
              type="button"
              className={ctlBtn}
              onClick={onRetry}
              disabled={retryPending}
              data-testid="retry"
              title="重发最后一条消息；失败前已执行的工具可能重复执行"
            >
              重试
            </button>
          ) : null}
        </div>
      ) : null}
      {permissionTimeout ? (
        <div className={interruptBanner} data-testid="permission-timeout-banner">
          <span>
            工具「{permissionTimeout.tool}
            」等待确认超时。重新询问将重新打开确认弹窗，不会重复执行已完成的工具；
            在弹窗中勾选「本会话始终允许」可避免该工具反复请求确认。
            若宽限期满仍未处理，该工具将被自动拒绝，
            {permissionTimeout.timeoutAction === 'pause'
              ? '对话随即暂停，等你点击「恢复」继续。'
              : '对话继续执行。'}
          </span>
          {onReopenPermission ? (
            <Button
              onClick={onReopenPermission}
              data-testid="permission-reopen"
              title="重新打开该工具的确认弹窗；本回合已执行的工具不会重复执行"
              variant="outline"
            >
              重新询问
            </Button>
          ) : null}
          {onDenyTimedOutPermission ? (
            <Button onClick={onDenyTimedOutPermission} title="拒绝该工具并继续" variant="outline">
              拒绝并继续
            </Button>
          ) : null}
        </div>
      ) : null}
      {workflowProgress ? (
        <div className={wfProgressBanner} data-testid="workflow-progress-banner">
          <span className={wfProgressDot} aria-hidden="true" />
          <span className={wfProgressText} title="工作流执行进度">
            工作流进行中：{workflowProgress.message}
          </span>
        </div>
      ) : null}
      {topPanel}
      {viewMode === 'table' && timeline.length > 0 ? (
        <TableView rows={timeline} sessionId={sessionId} />
      ) : (
        // biome-ignore lint/a11y/noStaticElementInteractions: 消息流滚动容器需捕获滚轮/触摸/键盘以判断用户是否上滚阅读，语义角色由内部时间线提供
        <div
          className={stream}
          data-testid="stream"
          ref={streamRef}
          onScroll={handleStreamScroll}
          onWheel={handleStreamWheel}
          onTouchStart={handleStreamTouchStart}
          onTouchMove={handleStreamTouchMove}
          onKeyDown={handleStreamKeyDown}
          onMouseDown={handleStreamMouseDown}
        >
          {viewMode === 'chat' && (
            <StickyUserMessage containerRef={streamRef} messages={stickyUserMessages} />
          )}
          {timeline.length === 0 && emptyState}
          <TimelineChat rows={timeline} showAllJson={viewMode === 'json'} />
          {isStreaming && <StreamingIndicator />}
          {!isStreaming && recap && (
            <p className={recapRow} data-testid="session-recap">
              ※ 回顾：{recap}
            </p>
          )}
          {!following ? (
            <button
              type="button"
              className={jumpBtn}
              onClick={() => scrollToBottom('smooth')}
              data-testid="jump-to-bottom"
            >
              ↓ 回到底部
            </button>
          ) : null}
        </div>
      )}
      {bottomPanel}
      <div
        className={permissionMode === 'auto' ? `${footerBar} ${footerBarAuto}` : footerBar}
        data-testid="permission-mode-bar"
      >
        {modelBar && <div className={footerLeft}>{modelBar}</div>}
        <div className={footerRight}>
          {permissionLoadError ? (
            <span className={modeError} role="alert" data-testid="permission-mode-error">
              权限状态读取失败：{permissionLoadError}
              <button
                type="button"
                className={modeErrorRetry}
                onClick={loadPermissionMode}
                data-testid="permission-mode-retry"
              >
                重试
              </button>
            </span>
          ) : null}
          {permissionModeError ? (
            <span className={modeError} role="alert" data-testid="permission-mode-set-error">
              切换权限模式失败：{permissionModeError}
              {permissionModeTarget ? (
                <button
                  type="button"
                  className={modeErrorRetry}
                  onClick={() => void applyPermissionMode(permissionModeTarget)}
                  disabled={permissionModeSaving !== null}
                  data-testid="permission-mode-set-retry"
                >
                  重试
                </button>
              ) : null}
            </span>
          ) : null}
          {alwaysAllow.length > 0 && (
            <div className={allowChips} data-testid="always-allow-chips">
              {alwaysAllow.map((tool) => (
                <span key={tool} className={allowChip}>
                  始终允许 {tool}
                  <button
                    type="button"
                    className={chipRemove}
                    onClick={() => removeAlwaysAllow(tool)}
                    aria-label={`移除 ${tool} 的始终允许`}
                    title="移出本会话白名单"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          {alwaysAllowError ? (
            <span className={modeError} role="alert" data-testid="always-allow-error">
              移出白名单失败：{alwaysAllowError}
            </span>
          ) : null}
          <label
            className={permissionMode === 'auto' ? `${modeToggle} ${modeWarn}` : modeToggle}
            data-testid={permissionMode === 'auto' ? 'permission-mode-warning' : undefined}
            title={
              permissionMode === 'auto'
                ? sessionId
                  ? '本会话自动授权已开启：所有工具（含 bash）免确认执行（会话级覆盖，重启后仍生效）'
                  : '全局自动授权已开启：所有会话的所有工具（含 bash）免确认执行（写入全局配置，重启后仍生效）'
                : undefined
            }
          >
            <input
              type="checkbox"
              checked={permissionMode === 'auto'}
              onChange={togglePermissionMode}
              disabled={permissionModeSaving !== null}
              data-testid="permission-mode-toggle"
            />
            {permissionMode === 'auto'
              ? `⚠ 自动授权已开启${sessionId ? '（本会话）' : '（全局，已保存）'}`
              : `自动授权${sessionId ? '（本会话）' : '（全局）'}`}
          </label>
          {permissionMode !== 'auto' && !permissionLoadError && (
            <span
              className={modeHint}
              data-testid="permission-mode-hint"
              title={
                sessionId
                  ? '本会话工具执行前逐个确认；「始终允许」白名单除外（重启后仍生效）'
                  : '全局默认授权模式：所有会话的工具执行前逐个确认（写入全局配置，重启后仍生效）'
              }
            >
              工具执行前逐个确认{sessionId ? '（本会话）' : '（全局默认）'}
            </span>
          )}
          {sessionId ? (
            <label
              className={sessionMode === 'plan' ? `${modeToggle} ${modeWarn}` : modeToggle}
              data-testid="plan-mode-bar"
              title="Plan 模式只允许只读工具调研；agent 调用 propose_plan 提交计划，你批准后自动切回普通模式并执行"
            >
              <input
                type="checkbox"
                checked={sessionMode === 'plan'}
                onChange={togglePlanMode}
                disabled={planModeSaving}
                data-testid="plan-mode-toggle"
              />
              {sessionMode === 'plan' ? 'Plan 模式（只读规划，待批准）' : 'Plan 模式'}
            </label>
          ) : null}
          {planModeError ? (
            <span className={modeError} role="alert" data-testid="plan-mode-error">
              切换 Plan 模式失败：{planModeError}
            </span>
          ) : null}
          {toolToggle}
        </div>
      </div>
      <Composer
        projectId={projectId}
        agents={agents}
        onSend={handleSend}
        restoreDraft={restoreDraft}
        draftScope={sessionId ? `s:${sessionId}` : projectId ? `p:${projectId}` : undefined}
        onAbort={onAbort}
        onSteer={onSteer}
        isStreaming={isStreaming}
        queuedCount={queuedCount}
        creating={creating}
        hasHistory={timeline.length > 0}
        supportsVision={supportsVision}
        predictNext={
          sessionId && assist?.predictionEnabled ? { sessionId, enabled: true } : undefined
        }
        onEmptyChange={setComposerEmpty}
        permission={
          pendingPermission
            ? { tool: pendingPermission.tool, input: pendingPermission.input }
            : null
        }
        permissionAllowAlways={!!sessionId}
        onPermissionConfirm={(alwaysAllow) =>
          pendingPermission && onConfirm(pendingPermission.toolCallId, true, alwaysAllow)
        }
        onPermissionCancel={() =>
          pendingPermission && onConfirm(pendingPermission.toolCallId, false)
        }
      />
    </div>
  )
}
