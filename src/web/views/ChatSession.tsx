import { css } from '@linaria/core'
import { useRouter } from '@native-router/react'
import { permissionTimeoutPauseReason } from '@shared/permissions.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from 'haze-ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArchivePanel } from '@/components/ArchivePanel.js'
import { Dialog } from '@/components/Dialog.js'
import { SegmentBreakDialog } from '@/components/SegmentBreakDialog.js'
import { SessionSummary } from '@/components/SessionSummary.js'
import { AskFormModal } from '@/components/session/AskFormModal.js'
import { PlanPanel } from '@/components/session/PlanPanel.js'
import { ShakeProvider } from '@/components/session/ShakeContext.js'
import { SubagentPanel } from '@/components/session/SubagentPanel.js'
import { mergeSessionMessages } from '@/components/session/utils/normalizeParts.js'
import { buildTimeline } from '@/components/session/utils/timeline.js'
import { TodoPanel } from '@/components/TodoPanel.js'
import { TrustRequiredDialog } from '@/components/TrustRequiredDialog.js'
import { clearSessionDraft } from '@/composer/draft.js'
import type { ImagePart, Prompt } from '@/composer/types.js'
import { failedSendReason } from '@/hooks/failedSendReason.js'
import { pendingFirstMessage } from '@/hooks/pendingFirstMessage.js'
import { useAgent } from '@/hooks/useAgent.js'
import { useChat } from '@/hooks/useChat.js'
import { useComposerDefaults } from '@/hooks/useComposerDefaults.js'
import { useRetryResume } from '@/hooks/useRetryResume.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { invalidateSessionLists, useMessages } from '@/hooks/useSession.js'
import { useShake } from '@/hooks/useShake.js'
import { useSupportsVision } from '@/hooks/useSupportsVision.js'
import { navigateTo } from '@/navigateTo.js'
import {
  llmDetailsQueryOptions,
  sessionAPI,
  sessionMetaKey,
  sessionMetaQueryOptions,
  sessionTreeKey,
} from '@/services/session.js'
import { disabledCss } from '@/styles/shared.js'
import { downloadJson } from '@/utils/download.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'
import { interruptBanner } from '@/views/_shared/bannerStyles.js'
import { useAgents, useComposerBar } from '@/views/_shared/ComposerBar.js'
import { chatSendOptions } from '@/views/_shared/sendOptions.js'
import { Chat, type SendPayload } from '@/views/Chat.js'
import { ChatHistoryError, ChatSkeleton, ChatWelcome, SetupBanner } from '@/views/ChatView.js'

const bannerError = css`
  color: var(--haze-color-danger);
`

const shakeBtn = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--haze-color-border);
  border-radius: 4px;
  background: transparent;
  font-size: 12px;
  color: var(--haze-color-text-secondary);
  cursor: pointer;

  &:hover {
    background: var(--haze-color-bg-subtle);
  }

  ${disabledCss}
`

const shakeToolbar = css`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 2px 10px;
  border: 1px solid color-mix(in srgb, var(--haze-color-warning) 50%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--haze-color-warning) 8%, transparent);
  font-size: 12px;
  color: var(--haze-color-warning);

  & > span {
    color: var(--haze-color-text-secondary);
  }

  & > button {
    border: 1px solid var(--haze-color-border);
    border-radius: 3px;
    padding: 1px 8px;
    font-size: 11px;
    cursor: pointer;
    background: var(--haze-color-bg);
    color: var(--haze-color-text);

    &:hover {
      background: var(--haze-color-bg-subtle);
    }

    &:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
  }
`

const shakeErrorLine = css`
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 4px;
  font-size: 12px;
  color: var(--haze-color-danger);
`

const shakeExitBtn = css`
  border: none !important;
  background: transparent !important;
  color: var(--haze-color-text-secondary) !important;
  padding: 0 4px !important;

  &:hover {
    color: var(--haze-color-text) !important;
  }
`

const exportChoiceDesc = css`
  font-size: 13px;
  line-height: 1.6;
  color: var(--haze-color-text);
`

const exportChoiceNote = css`
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--haze-color-text-secondary);
`

const exportChoiceError = css`
  margin-top: 8px;
  padding: 6px 10px;
  border: 1px solid var(--haze-color-danger);
  border-radius: 6px;
  font-size: 12px;
  color: var(--haze-color-danger);
`

const exportChoiceBtn = css`
  padding: 4px 12px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  font-size: 13px;
  cursor: pointer;
  ${disabledCss}
`

const exportBranchRetry = css`
  padding: 0;
  border: none;
  background: transparent;
  color: var(--haze-color-primary);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
`

const exportChoicePrimary = css`
  padding: 4px 12px;
  border: 1px solid var(--haze-color-primary);
  border-radius: 6px;
  background: var(--haze-color-primary);
  color: var(--haze-color-on-primary, #fff);
  font-size: 13px;
  cursor: pointer;
  ${disabledCss}
`

export function ChatSession({
  projectId,
  sessionId,
  terminalToggle,
}: {
  projectId: string
  sessionId: string
  terminalToggle?: { open: boolean; onToggle: () => void }
}) {
  const chat = useChat(sessionId, projectId)
  const agent = useAgent(sessionId)
  const qc = useQueryClient()
  const router = useRouter()
  const {
    data: history,
    isLoading,
    isError: historyFailed,
    error: historyError,
    refetch: refetchHistory,
  } = useMessages(sessionId)
  const { selection, setSelection, enabledTools, setEnabledTools, agentName, setAgentName } =
    useComposerDefaults(projectId)
  const {
    data: sessionMeta,
    isError: sessionMetaFailed,
    error: sessionMetaError,
    isFetching: sessionMetaFetching,
    refetch: refetchSessionMeta,
  } = useQuery(sessionMetaQueryOptions(sessionId))
  const sessionMetaErrorMessage = sessionMetaError ? messageOf(sessionMetaError) : null
  const [orphanNotice, setOrphanNotice] = useState(false)
  const [rebindError, setRebindError] = useState<string | null>(null)
  const rebindToCurrent = useMutation({
    mutationFn: () => sessionAPI.rebind(sessionId, projectId),
    onMutate: () => setRebindError(null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: sessionTreeKey() })
      qc.invalidateQueries({ queryKey: sessionMetaKey(sessionId) })
      setOrphanNotice(false)
      setRebindError(null)
    },
    onError: (e: unknown) => setRebindError(messageOf(e)),
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId 只是复位的触发条件，不参与计算
  useEffect(() => {
    setOrphanNotice(false)
    setRebindError(null)
  }, [sessionId])
  useEffect(() => {
    if (!sessionMeta) return
    if (sessionMeta.projectId && sessionMeta.projectId !== projectId) {
      navigateTo(router, '/projects/:projectId/sessions/:sessionId', {
        params: { projectId: sessionMeta.projectId, sessionId },
      })
    } else if (!sessionMeta.projectId) {
      setOrphanNotice(true)
    }
  }, [sessionMeta, projectId, sessionId, router])
  const { data: agentsData } = useAgents()
  const consumed = useRef(false)
  const lastFailedSend = useRef<{
    text: string
    prompt: Prompt
    images: ImagePart[]
    files: string[]
  } | null>(null)
  const chatRef = useRef(chat)
  chatRef.current = chat

  const [coldStartInterrupted, setColdStartInterrupted] = useState(false)
  const [coldStartPaused, setColdStartPaused] = useState(false)
  const [coldStartError, setColdStartError] = useState<string | null>(null)
  const coldStartGuard = useScopeGuard(sessionId)
  const checkSessionState = useCallback(() => {
    const gen = coldStartGuard.token()
    setColdStartInterrupted(false)
    setColdStartPaused(false)
    setColdStartError(null)
    sessionAPI
      .status(sessionId)
      .then((s) => {
        if (coldStartGuard.stale(gen)) return
        if (s._tag === 'interrupted') setColdStartInterrupted(true)
        else if (s._tag === 'paused') setColdStartPaused(true)
      })
      .catch((err: unknown) => {
        if (coldStartGuard.stale(gen)) return
        setColdStartError(messageOfOr(err, '状态检查失败'))
      })
    sessionAPI
      .open(sessionId)
      .then(() => qc.invalidateQueries({ queryKey: sessionTreeKey() }))
      .catch(() => {})
  }, [sessionId, qc, coldStartGuard.token, coldStartGuard.stale])
  useEffect(() => {
    checkSessionState()
  }, [checkSessionState])

  useEffect(() => {
    void chat.attach()
  }, [chat.attach])

  const showInterruptBanner = coldStartInterrupted || chat.interrupted

  const messages = useMemo(
    () => mergeSessionMessages(history ?? [], chat.messages),
    [history, chat.messages],
  )

  const {
    data: segments,
    isError: llmDetailsFailed,
    error: llmDetailsError,
    isFetching: llmDetailsFetching,
    refetch: refetchLlmDetails,
  } = useQuery({
    ...llmDetailsQueryOptions(sessionId),
    staleTime: 10_000,
  })
  const llmDetailsErrorMessage = llmDetailsError ? messageOf(llmDetailsError) : null

  const unfinishedRange =
    sessionMeta?.metadata.unfinishedSinceEntryId && sessionMeta?.metadata.unfinishedUntilEntryId
      ? {
          sinceId: sessionMeta.metadata.unfinishedSinceEntryId,
          untilId: sessionMeta.metadata.unfinishedUntilEntryId,
        }
      : null
  const timeline = useMemo(
    () => buildTimeline(messages, segments ?? [], unfinishedRange),
    [messages, segments, unfinishedRange],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: 草稿 pending 仅按 sessionId 消费一次
  useEffect(() => {
    if (consumed.current) return
    const pending = pendingFirstMessage.get(sessionId)
    if (!pending) return
    consumed.current = true
    pendingFirstMessage.delete(sessionId)
    if (!pending.opts.agent) pending.opts.agent = agentName
    if (pending.opts.provider && pending.opts.model) {
      setSelection({ provider: pending.opts.provider, model: pending.opts.model })
    }
    if (pending.opts.tools) setEnabledTools(new Set(pending.opts.tools))
    lastFailedSend.current = {
      text: pending.text,
      prompt: pending.prompt ?? [],
      images: (pending.opts.images ?? []).map((img) => ({
        type: 'image' as const,
        mediaType: img.mediaType,
        data: img.data,
      })),
      files: pending.opts.files ?? [],
    }
    void chat.sendMessage(pending.text, pending.opts).then((ok) => {
      void cleanupEmptySessionOnFailure(ok, true)
    })
  }, [sessionId])

  const handleSend = (payload: SendPayload) => {
    agent.resetPaused()
    const firstMessage = messages.length === 0
    return chat
      .sendMessage(payload.text, chatSendOptions(selection, agentName, enabledTools, payload))
      .then((ok) => {
        if (!ok && firstMessage) lastFailedSend.current = payload
        void cleanupEmptySessionOnFailure(ok, firstMessage)
        return ok
      })
  }

  const handleConfirm = (toolCallId: string, approved: boolean, alwaysAllow?: boolean) => {
    chat.confirm(
      toolCallId,
      approved,
      alwaysAllow ? chat.pendingPermission?.tool : undefined,
      chat.pendingPermission ?? undefined,
    )
  }

  const resumeAndClear = (clear: () => void) => {
    void agent.resume().then((resumed) => {
      if (resumed) clear()
    })
  }

  const cleanupEmptySessionOnFailure = async (ok: boolean, firstMessage: boolean) => {
    if (ok || !firstMessage) return
    const failure = chatRef.current.lastFailure.current
    if (failure.gate) return
    try {
      const msgs = await sessionAPI.messages(sessionId)
      if (msgs.length === 0) {
        await sessionAPI.purgeEmpty(sessionId)
        clearSessionDraft(sessionId)
        void invalidateSessionLists(qc)
        failedSendReason.set(projectId, {
          reason: failure.reason ?? '消息发送失败，请重试后再次发送',
          payload: {
            text: lastFailedSend.current?.text ?? '',
            prompt: lastFailedSend.current?.prompt ?? [],
            images: lastFailedSend.current?.images ?? [],
            files: lastFailedSend.current?.files ?? [],
          },
        })
        navigateTo(router, '/projects/:projectId', { params: { projectId } })
      }
    } catch {}
  }

  const shake = useShake(sessionId, messages, qc)

  const [showArchives, setShowArchives] = useState(false)

  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [exportBranchCount, setExportBranchCount] = useState<number | null>(null)
  const [exportBranchFailed, setExportBranchFailed] = useState<string | null>(null)

  const exportGuard = useScopeGuard(sessionId)
  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId 只是复位的触发条件，不参与计算
  useEffect(() => {
    setShowArchives(false)
    setExporting(false)
    setExportError(null)
    setExportDialogOpen(false)
    setExportBranchCount(null)
    setExportBranchFailed(null)
  }, [sessionId])

  const openExportDialog = async () => {
    const gen = exportGuard.token()
    setExportError(null)
    setExportBranchCount(null)
    setExportBranchFailed(null)
    setExportDialogOpen(true)
    try {
      const branches = await sessionAPI.branches(sessionId)
      if (exportGuard.stale(gen)) return
      setExportBranchCount(branches.length)
    } catch (err) {
      if (exportGuard.stale(gen)) return
      setExportBranchFailed(messageOfOr(err, '无法读取派生分支'))
    }
  }

  const runExport = async (includeSnapshots: boolean) => {
    if (exporting) return
    const gen = exportGuard.token()
    setExporting(true)
    setExportError(null)
    try {
      const data = await sessionAPI.exportSession(sessionId, { includeSnapshots })
      const title = (data.session.title || 'session').replace(/[^\w一-鿿-]+/g, '_')
      downloadJson(`${title}.c0de-session.json`, data)
      if (!exportGuard.stale(gen)) setExportDialogOpen(false)
    } catch (err) {
      if (exportGuard.stale(gen)) return
      const reason = messageOf(err)
      setExportError(reason ? `导出失败：${reason}` : '导出失败，请重试')
    } finally {
      if (!exportGuard.stale(gen)) setExporting(false)
    }
  }

  const closeExportDialog = () => {
    if (exporting) return
    setExportDialogOpen(false)
    setExportError(null)
  }

  const { handleResume, handleRetryLast, resendPending, resendError, clearResendError } =
    useRetryResume({
      sessionId,
      chat,
      qc,
      selection,
      agentName,
      onResumeStart: () => setColdStartInterrupted(false),
    })
  const supportsVision = useSupportsVision(projectId, selection)
  const composerBar = useComposerBar({
    projectId,
    agentName,
    onAgentNameChange: setAgentName,
    selection,
    onSelectionChange: setSelection,
    enabledTools,
    onEnabledToolsChange: setEnabledTools,
    disabled: chat.isStreaming,
  })

  const historyErrorMessage = historyError ? messageOf(historyError) : null
  const rebindButton = (
    <Button
      variant="outline"
      onClick={() => rebindToCurrent.mutate()}
      disabled={rebindToCurrent.isPending}
    >
      归属到当前项目
    </Button>
  )
  const dismissInterruptButton = (label: string) => (
    <Button
      variant="outline"
      onClick={() => {
        setColdStartInterrupted(false)
        chat.clearInterrupted()
      }}
    >
      {label}
    </Button>
  )

  if (isLoading && messages.length === 0) return <ChatSkeleton />
  return (
    <ShakeProvider value={shake.shakeContextValue}>
      <Chat
        projectId={projectId}
        sessionId={sessionId}
        agents={agentsData?.agents ?? []}
        timeline={timeline}
        isStreaming={chat.isStreaming}
        usage={chat.usage}
        error={chat.error}
        pendingPermission={chat.pendingPermission}
        queuedCount={chat.queuedCount}
        permissionTimeout={chat.permissionTimeout}
        workflowProgress={chat.workflowProgress}
        onReopenPermission={chat.reopenPermission}
        onDenyTimedOutPermission={chat.denyTimedOutPermission}
        onSend={handleSend}
        onAbort={chat.abort}
        onConfirm={handleConfirm}
        onRetry={() => void handleRetryLast()}
        retryPending={resendPending}
        onPause={agent.pause}
        onResume={() => resumeAndClear(chat.clearRunPaused)}
        onSteer={chat.steer}
        paused={agent.paused || chat.runPaused}
        controlError={agent.error}
        abortError={chat.abortError}
        supportsVision={supportsVision}
        emptyState={
          historyFailed && messages.length === 0 ? (
            <ChatHistoryError
              message={historyErrorMessage ?? ''}
              onRetry={() => void refetchHistory()}
            />
          ) : (
            <ChatWelcome />
          )
        }
        terminalToggle={terminalToggle}
        modelBar={composerBar.modelBar}
        toolToggle={composerBar.toolToggle}
        bottomPanel={<TodoPanel sessionId={sessionId} projectId={projectId} />}
        topPanel={
          <>
            <SetupBanner projectId={projectId} />
            {sessionMeta?.metadata?.plan ? <PlanPanel plan={sessionMeta.metadata.plan} /> : null}
            {chat.subagents.length > 0 ? <SubagentPanel subagents={chat.subagents} /> : null}
            {sessionMetaFailed ? (
              <div className={interruptBanner} role="alert" data-testid="session-meta-error">
                <span>
                  会话信息读取失败，无法校验会话归属、孤儿归属入口与中断状态：
                  {sessionMetaErrorMessage || '未知原因'}
                </span>
                <Button
                  variant="outline"
                  onClick={() => void refetchSessionMeta()}
                  disabled={sessionMetaFetching}
                  data-testid="session-meta-retry"
                >
                  重试
                </Button>
              </div>
            ) : null}
            {llmDetailsFailed ? (
              <div className={interruptBanner} role="alert" data-testid="llm-details-error">
                <span>
                  调用明细读取失败，本时间线里的 LLM 调用与分段标记不可见（不是本次会话没有调用）：
                  {llmDetailsErrorMessage || '未知原因'}
                </span>
                <Button
                  variant="outline"
                  onClick={() => void refetchLlmDetails()}
                  disabled={llmDetailsFetching}
                  data-testid="llm-details-retry"
                >
                  重试
                </Button>
              </div>
            ) : null}
            {orphanNotice && (
              <div className={interruptBanner} data-testid="orphan-session-banner">
                {sessionMeta?.worktreePath ? (
                  <>
                    <span>
                      该会话未归属任何项目（来自 CLI）：工具将在其原目录执行（
                      {sessionMeta.worktreePath}
                      ）。归属到当前项目可将其纳入项目会话列表。
                    </span>
                    {rebindButton}
                  </>
                ) : (
                  <>
                    <span>
                      该会话未归属任何项目（原项目已删除），无法执行工具。归属到当前项目后可继续使用。
                    </span>
                    {rebindButton}
                  </>
                )}
                {rebindError && (
                  <span className={bannerError} role="alert" data-testid="orphan-rebind-error">
                    归属到当前项目失败：{rebindError}
                  </span>
                )}
              </div>
            )}
            {resendError && (
              <div className={interruptBanner} role="alert" data-testid="resend-error">
                <span>{resendError}</span>
                <Button variant="outline" onClick={clearResendError}>
                  知道了
                </Button>
              </div>
            )}
            {coldStartError && !chat.isStreaming && (
              <div className={interruptBanner} role="alert" data-testid="cold-start-error">
                <span>
                  无法确认该会话上次是否正常结束：{coldStartError}
                  （若是被服务重启打断，恢复入口可能未显示，可重新检查）
                </span>
                <Button variant="outline" onClick={() => checkSessionState()}>
                  重新检查
                </Button>
              </div>
            )}
            {chat.attachError && !chat.isStreaming && (
              <div className={interruptBanner} role="alert" data-testid="attach-error">
                <span>
                  无法确认该会话是否有进行中的对话：{chat.attachError}
                  （若确实在运行，终止/恢复入口此刻不会显示，请重新检查后再操作）
                </span>
                <Button variant="outline" onClick={() => chat.retryAttach()}>
                  重新检查
                </Button>
              </div>
            )}
            {showInterruptBanner && !chat.isStreaming && (
              <div className={interruptBanner} data-testid="interrupt-banner">
                {sessionMeta?.agentType === 'workflow' ? (
                  <>
                    <span>
                      工作流执行已中断（服务可能已重启）。工作流运行会话无 user 消息可重发，
                      无法原地恢复：
                      {sessionMeta.metadata?.workflowName
                        ? `可在任意会话重新执行 /workflow run ${sessionMeta.metadata.workflowName} 发起新的运行（新会话节点）。`
                        : '可重新执行 /workflow run <name> 发起新的运行（新会话节点）。'}
                    </span>
                    {dismissInterruptButton('知道了')}
                  </>
                ) : (
                  <>
                    <span>
                      连接已中断（服务可能已重启）。恢复将重发上一条消息，已执行的工具可能重复执行
                    </span>
                    <Button
                      variant="outline"
                      onClick={() => void handleResume()}
                      disabled={resendPending}
                      title="重发上一条消息继续；中断前已执行的工具（bash/git 等）可能再次执行"
                    >
                      恢复对话
                    </Button>
                    {dismissInterruptButton('忽略')}
                  </>
                )}
              </div>
            )}
            {chat.attachedRun && (
              <div className={interruptBanner} data-testid="attached-run-banner">
                <span>
                  对话正在运行中（可能在其他标签页启动，或挂起期间切换了页面）。完成后自动刷新。
                </span>
                <Button variant="outline" onClick={() => chat.abort()} title="中止后台运行中的对话">
                  中止
                </Button>
              </div>
            )}
            {chat.runPaused && chat.isStreaming && (
              <div className={interruptBanner} data-testid="run-paused-banner">
                <span>{chat.runPauseReason ?? permissionTimeoutPauseReason('对话')}</span>
                <Button
                  variant="outline"
                  onClick={() => {
                    resumeAndClear(chat.clearRunPaused)
                  }}
                  title="恢复 run：从暂停点继续执行"
                >
                  恢复
                </Button>
              </div>
            )}
            {chat.compactionNotice && (
              <div className={interruptBanner} data-testid="compaction-notice-banner">
                <span>{chat.compactionNotice}</span>
                <Button
                  variant="outline"
                  onClick={() => chat.clearCompactionNotice()}
                  title="关闭提示"
                >
                  知道了
                </Button>
              </div>
            )}
            {coldStartPaused && !chat.isStreaming && (
              <div className={interruptBanner} data-testid="paused-banner">
                <span>对话处于暂停状态，可继续执行</span>
                <Button
                  variant="outline"
                  onClick={() => {
                    resumeAndClear(() => setColdStartPaused(false))
                  }}
                >
                  继续对话
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setColdStartPaused(false)
                    chat.clearInterrupted()
                  }}
                >
                  忽略
                </Button>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, padding: '4px 12px' }}>
              {shake.shakeMode ? (
                <div className={shakeToolbar} data-testid="shake-toolbar">
                  <span>⚡ Shake 模式</span>
                  <span>
                    已选 {shake.shakeSelected.size}/{shake.shakeRegions.length} · 省{' '}
                    {shake.shakeSelectedTokens}t
                  </span>
                  <Button
                    variant="outline"
                    onClick={() =>
                      shake.setShakeSelected(new Set(shake.shakeRegions.map((r) => r.id)))
                    }
                    data-testid="shake-select-all"
                  >
                    全选
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => shake.setShakeSelected(new Set())}
                    data-testid="shake-deselect-all"
                  >
                    取消全选
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      shake.shakeMutation.mutate({
                        sessionId,
                        regionIds: [...shake.shakeSelected],
                      })
                    }
                    disabled={shake.shakeSelected.size === 0 || shake.shakeMutation.isPending}
                    data-testid="shake-submit"
                  >
                    {shake.shakeMutation.isPending ? '提交中…' : '提交 Shake'}
                  </Button>
                  <button
                    type="button"
                    className={shakeExitBtn}
                    onClick={shake.exitShakeMode}
                    data-testid="shake-exit"
                    aria-label="退出 Shake"
                  >
                    ✕
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className={shakeBtn}
                  onClick={() => void shake.handleShakeOpen()}
                  disabled={chat.isStreaming}
                  data-testid="shake-button"
                >
                  ⚡ Shake
                </button>
              )}
              <button
                type="button"
                className={shakeBtn}
                onClick={() => setShowArchives(true)}
                data-testid="archive-button"
                title="查看 /clear、Shake、压缩归档的原始内容"
              >
                归档
              </button>
              <button
                type="button"
                className={shakeBtn}
                onClick={() => void openExportDialog()}
                disabled={exporting}
                data-testid="export-button"
                title="导出会话（消息 + 归档）为 JSON 文件"
              >
                {exporting ? '导出中…' : '导出'}
              </button>
              <SessionSummary sessionId={sessionId} />
            </div>
            {shake.shakeError ? (
              <div className={shakeErrorLine} role="alert" data-testid="shake-error">
                <span>Shake 失败：{shake.shakeError}</span>
                {shake.shakeMode ? null : (
                  <button
                    type="button"
                    className={shakeBtn}
                    onClick={() => void shake.handleShakeOpen()}
                    data-testid="shake-retry"
                  >
                    重试
                  </button>
                )}
              </div>
            ) : null}
          </>
        }
      />
      {exportDialogOpen && (
        <Dialog
          open
          onClose={closeExportDialog}
          closeDisabled={exporting}
          title="导出会话 JSON"
          testId="export-dialog"
          footer={
            <>
              <button
                type="button"
                className={exportChoiceBtn}
                onClick={closeExportDialog}
                disabled={exporting}
              >
                取消
              </button>
              <button
                type="button"
                className={exportChoiceBtn}
                data-testid="export-include-snapshots"
                onClick={() => void runExport(true)}
                disabled={exporting || (exportBranchCount === null && !exportBranchFailed)}
              >
                包含文件快照导出
              </button>
              <button
                type="button"
                className={exportChoicePrimary}
                data-testid="export-strip-snapshots"
                onClick={() => void runExport(false)}
                disabled={exporting || (exportBranchCount === null && !exportBranchFailed)}
              >
                {exporting ? '导出中…' : '剥离快照导出（推荐）'}
              </button>
            </>
          }
        >
          <div className={exportChoiceDesc}>
            归档里的「文件快照」是被压缩进上下文的<strong>文件内容</strong>。剥离后对话、
            统计、归档结构都不受影响，只是不带文件正文——分享导出文件时不会泄露这些内容。
          </div>
          <div className={exportChoiceNote} data-testid="export-branch-note">
            {exportBranchFailed ? (
              <>
                无法确认派生分支数量（{exportBranchFailed}）：导出只含本会话的消息与归档，
                分支内容不在其中。
                <button
                  type="button"
                  className={exportBranchRetry}
                  data-testid="export-branch-retry"
                  onClick={() => void openExportDialog()}
                >
                  重试检查
                </button>
              </>
            ) : exportBranchCount === null ? (
              '正在检查派生分支…'
            ) : exportBranchCount > 0 ? (
              `该会话有 ${exportBranchCount} 个派生分支：导出只含本会话的消息与归档，分支内容不在其中。`
            ) : (
              '导出内容：本会话的全部消息与归档。'
            )}
          </div>
          {exportError ? (
            <div className={exportChoiceError} role="alert" data-testid="export-dialog-error">
              {'⚠'} {exportError}
            </div>
          ) : null}
        </Dialog>
      )}
      {chat.pendingAsk && (
        <AskFormModal
          key={chat.pendingAsk.askId}
          askId={chat.pendingAsk.askId}
          questions={chat.pendingAsk.questions}
          onSubmit={chat.answerAsk}
        />
      )}
      {chat.pendingSegmentBreak && (
        <SegmentBreakDialog
          activeSegment={chat.pendingSegmentBreak.activeSegment}
          onConfirm={() => chat.confirmBreak(false)}
          onCompact={() => chat.confirmBreak(true)}
          onCancel={() => {
            const seg = chat.pendingSegmentBreak?.activeSegment
            if (seg) {
              setSelection({ provider: seg.provider, model: seg.model })
              setEnabledTools(new Set(seg.tools))
            }
            chat.cancelBreak()
          }}
        />
      )}
      {chat.pendingTrust && (
        <TrustRequiredDialog
          projectName={chat.pendingTrust.projectName}
          items={chat.pendingTrust.items}
          error={chat.trustError}
          busy={chat.trustPending}
          onConfirm={() => void chat.confirmTrust()}
          onCancel={() => chat.cancelTrust()}
        />
      )}
      {showArchives && (
        <ArchivePanel sessionId={sessionId} onClose={() => setShowArchives(false)} />
      )}
    </ShakeProvider>
  )
}
