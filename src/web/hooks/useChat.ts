import type { AskAnswers } from '@shared/types/ask.js'
import type { Message, MessageContent } from '@shared/types/message.js'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  broadcastRunState,
  type ChatActions,
  type ChatOpts,
  type ChatState,
  INITIAL,
  type LastFailure,
  type PendingAsk,
  type PendingPermission,
  type PendingSegmentBreak,
  type PendingTrust,
  RUN_CHANNEL,
  type RunStateMessage,
  reduceChatEvent,
  sealInFlightTools,
  TAB_ID,
} from '@/hooks/chatState.js'
import { invalidateGitState } from '@/hooks/gitState.js'
import { generateId } from '@/hooks/id.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { type ActiveAgentRun, agentAPI } from '@/services/agent.js'
import { askAPI } from '@/services/ask.js'
import { queueChatMessage, sendChatMessage } from '@/services/chat.js'
import { filePathPrefix } from '@/services/file.js'
import { permissionAPI } from '@/services/permission.js'
import { projectAPI } from '@/services/project.js'
import {
  llmDetailsKey,
  sessionAPI,
  sessionArchivesPrefix,
  sessionMessagesKey,
} from '@/services/session.js'
import { todoKey } from '@/services/todo.js'
import type { APIError } from '@/types/index.js'
import { subscribeChannel } from '@/utils/broadcast.js'
import { messageOf, messageOfOr } from '@/utils/errors.js'

const INTERRUPTED_REASON = '与服务的连接中断，消息未发出。请确认服务仍在运行后重试'

const COMPACTION_SKIP_REASON: Record<string, string> = {
  too_few_messages: '消息太少，无需压缩',
  nothing_to_compact: '没有可压缩的内容',
}

const ATTACH_MAX_ATTEMPTS = 3
const ATTACH_RETRY_DELAY = 3000

export function useChat(sessionId: string, projectId?: string): ChatState & ChatActions {
  const [state, setState] = useState<ChatState>(INITIAL)
  const abortRef = useRef<AbortController | null>(null)
  const scopeGuard = useScopeGuard()
  const permissionTimeoutRef = useRef<ChatState['permissionTimeout']>(null)
  permissionTimeoutRef.current = state.permissionTimeout
  const denyPendingRef = useRef(false)
  const queuedRef = useRef(false)
  const streamingRef = useRef(false)
  const attachedRef = useRef(false)
  const attachingRef = useRef(false)
  const mountedRef = useRef(true)
  const pollGuard = useScopeGuard()
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const attachGuard = useScopeGuard()
  const attachAttemptRef = useRef(0)
  const attachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const attachRef = useRef<() => Promise<void>>(async () => {})
  const decidedPermissionRef = useRef<Set<string>>(new Set())
  const pendingRef = useRef<PendingSegmentBreak | null>(null)
  const pendingTrustRef = useRef<PendingTrust | null>(null)
  const steerFailureRef = useRef<string | null>(null)
  const llmDetailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastFailureRef = useRef<LastFailure>({ reason: null, gate: null })

  const markInterrupted = useCallback((): void => {
    lastFailureRef.current = { reason: INTERRUPTED_REASON, gate: null }
    setState((s) => ({
      ...s,
      isStreaming: false,
      interrupted: true,
      messages: sealInFlightTools(s.messages),
    }))
  }, [])
  const qc = useQueryClient()

  const stopPoll = useCallback(() => {
    pollGuard.invalidate()
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [pollGuard.invalidate])

  const stopAttachRetry = useCallback(() => {
    attachGuard.invalidate()
    attachAttemptRef.current = 0
    if (attachTimerRef.current) {
      clearTimeout(attachTimerRef.current)
      attachTimerRef.current = null
    }
  }, [attachGuard.invalidate])

  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅依赖 sessionId 触发重置
  useEffect(() => {
    scopeGuard.invalidate()
    stopPoll()
    stopAttachRetry()
    streamingRef.current = false
    attachedRef.current = false
    attachingRef.current = false
    setState(INITIAL)
  }, [sessionId])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      stopPoll()
      stopAttachRetry()
    }
  }, [stopPoll, stopAttachRetry])

  const doStream = useCallback(
    async (content: string, opts: ChatOpts | undefined): Promise<boolean> => {
      const gen = scopeGuard.token()
      const isStale = () => scopeGuard.stale(gen)
      let connectionDropped = false
      let runOwnedElsewhere = false
      const controller = new AbortController()
      abortRef.current = controller
      streamingRef.current = true
      lastFailureRef.current = { reason: null, gate: null }
      broadcastRunState({ sessionId, active: true })
      let gotError = false
      const mutatingPaths = new Map<string, string>()
      try {
        const result = await sendChatMessage(
          sessionId,
          content,
          (event) => {
            if (event._tag === 'error') gotError = true
            if (
              event._tag === 'tool_call_start' &&
              (event.tool === 'write' || event.tool === 'edit')
            ) {
              const p = (event.input as { path?: unknown } | null)?.path
              if (typeof p === 'string' && p.length > 0) mutatingPaths.set(event.id, p)
            } else if (event._tag === 'tool_call_end') {
              const p = mutatingPaths.get(event.id)
              if (p !== undefined) {
                mutatingPaths.delete(event.id)
                qc.invalidateQueries({ queryKey: filePathPrefix(p) })
              }
            }
            if (!isStale()) setState((s) => reduceChatEvent(s, event))
            if (event._tag === 'llm_detail') {
              if (llmDetailTimerRef.current) clearTimeout(llmDetailTimerRef.current)
              llmDetailTimerRef.current = setTimeout(() => {
                qc.invalidateQueries({ queryKey: llmDetailsKey(sessionId) })
              }, 500)
            } else if (event._tag === 'todo_update') {
              qc.invalidateQueries({ queryKey: todoKey(sessionId) })
            } else if (event._tag === 'done' || event._tag === 'error') {
              if (llmDetailTimerRef.current) {
                clearTimeout(llmDetailTimerRef.current)
                llmDetailTimerRef.current = null
              }
              qc.invalidateQueries({ queryKey: llmDetailsKey(sessionId) })
              qc.invalidateQueries({ queryKey: sessionArchivesPrefix(sessionId) })
              if (projectId) invalidateGitState(qc, projectId)
            }
          },
          controller.signal,
          opts,
        )
        if (!result.done && !gotError) connectionDropped = true
        if (isStale()) return false
        if (connectionDropped) {
          markInterrupted()
        } else if (!result.done && gotError) {
          setState((s) => ({
            ...s,
            isStreaming: false,
            messages: sealInFlightTools(s.messages),
          }))
        }
        return result.done
      } catch (err) {
        const e = err as unknown as APIError
        const aborted = controller.signal.aborted
        if (!aborted && typeof e.status !== 'number') connectionDropped = true
        if (isStale()) return false
        const withdraw = (msgs: Message[]): Message[] => {
          const id = opts?.optimisticUserMessageId
          if (!id) return msgs
          const idx = msgs.findIndex((m) => m.id === id)
          return idx >= 0 ? msgs.filter((_, i) => i !== idx) : msgs
        }
        if (e.code === 'RUN_ACTIVE') {
          lastFailureRef.current = { reason: '该会话已有进行中的对话', gate: null }
          runOwnedElsewhere = true
          setState((s) => {
            const msgs = withdraw(s.messages)
            return { ...s, messages: msgs, isStreaming: false, error: '该会话已有进行中的对话' }
          })
          return false
        }
        if (
          e.code === 'NO_PROVIDER_CONFIGURED' ||
          e.code === 'PROVIDER_NOT_FOUND' ||
          e.code === 'MODEL_NOT_FOUND'
        ) {
          lastFailureRef.current = { reason: e.message, gate: null }
          setState((s) => {
            const msgs = withdraw(s.messages)
            return {
              ...s,
              messages: msgs,
              isStreaming: false,
              error: e.message,
            }
          })
          return false
        }
        if (e.code === 'WORKTREE_MISSING' || e.code === 'PROJECT_MISSING') {
          lastFailureRef.current = { reason: e.message, gate: null }
          setState((s) => {
            const msgs = withdraw(s.messages)
            return { ...s, messages: msgs, isStreaming: false, error: e.message }
          })
          return false
        }
        if (e.code === 'TRUST_REQUIRED') {
          const details = e.details as
            | {
                projectId?: string
                projectName?: string
                items?: Array<{ kind?: string; detail?: string }>
              }
            | undefined
          const pending: PendingTrust = {
            projectId: typeof details?.projectId === 'string' ? details.projectId : '',
            projectName: typeof details?.projectName === 'string' ? details.projectName : '该项目',
            items: (details?.items ?? [])
              .filter((i) => i && typeof i.detail === 'string')
              .map((i) => ({
                kind: typeof i.kind === 'string' ? i.kind : 'unknown',
                detail: i.detail as string,
              })),
            text: content,
            opts: opts ?? {},
            ...(opts?.optimisticUserMessageId
              ? { optimisticUserMessageId: opts.optimisticUserMessageId }
              : {}),
          }
          pendingTrustRef.current = pending
          lastFailureRef.current = { reason: e.message, gate: 'trust' }
          setState((s) => ({
            ...s,
            isStreaming: false,
            pendingTrust: pending,
            trustPending: false,
            trustError: null,
          }))
          return false
        }
        if (e.code === 'SEGMENT_BREAK_REQUIRED') {
          const details = e.details as
            | { activeSegment?: PendingSegmentBreak['activeSegment'] }
            | undefined
          const pending: PendingSegmentBreak = {
            activeSegment: details?.activeSegment ?? { provider: '', model: '', tools: [] },
            text: content,
            opts: opts ?? {},
            ...(opts?.optimisticUserMessageId
              ? { optimisticUserMessageId: opts.optimisticUserMessageId }
              : {}),
          }
          pendingRef.current = pending
          lastFailureRef.current = { reason: e.message, gate: 'segmentBreak' }
          setState((s) => ({ ...s, isStreaming: false, pendingSegmentBreak: pending }))
          return false
        }
        if (aborted) {
          if (llmDetailTimerRef.current) {
            clearTimeout(llmDetailTimerRef.current)
            llmDetailTimerRef.current = null
          }
          qc.invalidateQueries({ queryKey: llmDetailsKey(sessionId) })
          setState((s) => ({
            ...s,
            isStreaming: false,
            messages: sealInFlightTools(s.messages),
          }))
        } else if (typeof e.status === 'number') {
          const reason = e.message || `请求失败（HTTP ${e.status}）`
          lastFailureRef.current = { reason, gate: null }
          setState((s) => {
            const msgs = sealInFlightTools(withdraw(s.messages))
            return {
              ...s,
              messages: msgs,
              isStreaming: false,
              error: reason,
            }
          })
        } else {
          markInterrupted()
        }
        return false
      } finally {
        if (!isStale()) streamingRef.current = false
        if (connectionDropped) {
          if (!isStale() && mountedRef.current) void attachRef.current()
        } else if (!runOwnedElsewhere) {
          broadcastRunState({ sessionId, active: false })
        }
        if (!isStale() && queuedRef.current) {
          queuedRef.current = false
          setTimeout(() => {
            if (mountedRef.current) void attachRef.current()
          }, 600)
        }
      }
    },
    [sessionId, projectId, qc, scopeGuard.token, scopeGuard.stale, markInterrupted],
  )

  const sendMessage = useCallback(
    async (content: string, opts?: ChatOpts): Promise<boolean> => {
      const parts: MessageContent[] = [{ _tag: 'text', text: content }]
      for (const img of opts?.images ?? []) {
        parts.push({ _tag: 'image', mediaType: img.mediaType, data: img.data })
      }
      const userMsg: Message = {
        id: generateId(),
        sessionId,
        role: 'user',
        content: parts,
        tokenCount: 0,
        createdAt: Date.now(),
      }
      setState((s) => ({ ...INITIAL, messages: [...s.messages, userMsg], isStreaming: true }))
      return doStream(content, { ...opts, optimisticUserMessageId: userMsg.id })
    },
    [doStream, sessionId],
  )

  const confirmBreak = useCallback(
    async (withCompaction: boolean) => {
      const pending = pendingRef.current
      if (!pending) return
      pendingRef.current = null
      const gen = scopeGuard.token()
      let compactError: string | null = null
      if (withCompaction) {
        try {
          const result = await sessionAPI.compact(sessionId)
          if (scopeGuard.stale(gen)) return
          if (!result.compacted) {
            const why = result.reason
              ? (COMPACTION_SKIP_REASON[result.reason] ?? result.reason)
              : '当前上下文无需压缩'
            compactError = `会话未压缩：${why}，已按未压缩内容继续开新段`
          }
        } catch (err) {
          if (scopeGuard.stale(gen)) return
          compactError = `会话压缩失败：${messageOf(err)}，已按未压缩内容继续开新段`
        }
      }
      setState((s) => ({ ...s, isStreaming: true, error: compactError, pendingSegmentBreak: null }))
      await doStream(pending.text, {
        ...pending.opts,
        confirmSegmentBreak: true,
        ...(pending.optimisticUserMessageId
          ? { optimisticUserMessageId: pending.optimisticUserMessageId }
          : {}),
      })
    },
    [doStream, sessionId, scopeGuard.token, scopeGuard.stale],
  )

  const cancelBreak = useCallback(() => {
    const pending = pendingRef.current
    pendingRef.current = null
    setState((s) => {
      const id = pending?.optimisticUserMessageId
      const idx = id ? s.messages.findIndex((m) => m.id === id) : -1
      const msgs = idx >= 0 ? s.messages.filter((_, i) => i !== idx) : s.messages
      return { ...s, pendingSegmentBreak: null, isStreaming: false, messages: msgs }
    })
  }, [])

  const confirmTrust = useCallback(async () => {
    const pending = pendingTrustRef.current
    if (!pending) return
    pendingTrustRef.current = null
    const gen = scopeGuard.token()
    setState((s) => ({ ...s, trustPending: true, trustError: null }))
    try {
      await projectAPI.trust(pending.projectId)
    } catch (err) {
      if (scopeGuard.stale(gen)) return
      const message = `信任项目失败：${messageOf(err)}`
      pendingTrustRef.current = pending
      setState((s) => ({
        ...s,
        pendingTrust: pending,
        trustPending: false,
        trustError: message,
        error: message,
      }))
      return
    }
    if (scopeGuard.stale(gen)) return
    setState((s) => ({
      ...s,
      isStreaming: true,
      error: null,
      trustPending: false,
      trustError: null,
      pendingTrust: null,
    }))
    await doStream(pending.text, {
      ...pending.opts,
      ...(pending.optimisticUserMessageId
        ? { optimisticUserMessageId: pending.optimisticUserMessageId }
        : {}),
    })
  }, [doStream, scopeGuard.token, scopeGuard.stale])

  const cancelTrust = useCallback(() => {
    const pending = pendingTrustRef.current
    pendingTrustRef.current = null
    setState((s) => {
      const id = pending?.optimisticUserMessageId
      const idx = id ? s.messages.findIndex((m) => m.id === id) : -1
      const msgs = idx >= 0 ? s.messages.filter((_, i) => i !== idx) : s.messages
      return {
        ...s,
        pendingTrust: null,
        trustPending: false,
        trustError: null,
        isStreaming: false,
        messages: msgs,
      }
    })
  }, [])

  const abort = useCallback(() => {
    abortRef.current?.abort()
    setState((s) => ({ ...s, isStreaming: false, abortError: null }))
    const gen = scopeGuard.token()
    void agentAPI
      .abort(sessionId)
      .then((res) => {
        if (scopeGuard.stale(gen)) return
        if (res.aborted) return
        setState((s) => ({
          ...s,
          abortError:
            '终止没有送达：后端没有进行中的运行（可能已在其他标签页结束）。若界面仍显示运行中，请刷新确认。',
        }))
      })
      .catch((err) => {
        if (scopeGuard.stale(gen)) return
        setState((s) => ({
          ...s,
          abortError: `终止请求失败：${messageOf(err)}。agent 可能仍在后台继续执行工具，请刷新确认后再继续。`,
        }))
      })
  }, [sessionId, scopeGuard.token, scopeGuard.stale])

  const steer = useCallback(
    async (message: string): Promise<boolean> => {
      const text = message.trim()
      if (!text) return false
      if (!streamingRef.current) {
        return sendMessage(text)
      }
      const gen = scopeGuard.token()
      const failSteer = (reason: string) => {
        if (scopeGuard.stale(gen)) return
        steerFailureRef.current = reason
        setState((s) => ({ ...s, error: reason }))
      }
      let res: { queued: boolean; position?: number }
      try {
        res = await queueChatMessage(sessionId, text)
      } catch (err) {
        failSteer(`追加指令入队失败：${messageOf(err)}`)
        return false
      }
      if (scopeGuard.stale(gen)) return false
      if (!res.queued) {
        failSteer('追加指令未送达：后端没有受理排队请求，输入已保留。')
        return false
      }
      queuedRef.current = true
      setState((s) => {
        const next = {
          ...s,
          queuedCount: res.position ?? s.queuedCount + 1,
        }
        if (steerFailureRef.current && s.error === steerFailureRef.current) {
          steerFailureRef.current = null
          next.error = null
        }
        return next
      })
      return true
    },
    [sendMessage, sessionId, scopeGuard.token, scopeGuard.stale],
  )

  const confirm = useCallback(
    (
      toolCallId: string,
      approved: boolean,
      alwaysAllowTool?: string,
      pending?: PendingPermission,
    ) => {
      setState((s) => ({ ...s, pendingPermission: null }))
      decidedPermissionRef.current.add(toolCallId)
      const gen = scopeGuard.token()
      const doConfirm = () =>
        agentAPI.confirmTool(toolCallId, approved).catch((err) => {
          if (scopeGuard.stale(gen)) return
          const e = err as { status?: number }
          if (e?.status === 404) {
            setState((s) => ({
              ...s,
              error: '权限请求已被处理（可能在其他标签页确认/拒绝）或已中止，工具未执行',
            }))
          } else {
            setState((s) => ({
              ...s,
              error: '权限确认没有送达，工具仍在等待你的决定。请重新确认。',
              ...(pending ? { pendingPermission: pending } : {}),
            }))
          }
        })
      if (approved && alwaysAllowTool) {
        permissionAPI
          .setAlwaysAllow(alwaysAllowTool, sessionId)
          .catch((err) => {
            if (scopeGuard.stale(gen)) return
            const reason = messageOf(err)
            setState((s) => ({
              ...s,
              error: `「本会话始终允许 ${alwaysAllowTool}」未保存：${reason}（该工具本次仍按你的选择执行，下次会再次询问）`,
            }))
          })
          .finally(() => void doConfirm())
      } else {
        void doConfirm()
      }
    },
    [sessionId, scopeGuard.token, scopeGuard.stale],
  )

  const answerAsk = useCallback(
    async (askId: string, answers: AskAnswers): Promise<boolean> => {
      const gen = scopeGuard.token()
      try {
        await askAPI.answer(askId, answers)
        if (scopeGuard.stale(gen)) return true
        setState((s) => (s.pendingAsk?.askId === askId ? { ...s, pendingAsk: null } : s))
        return true
      } catch (err) {
        if (scopeGuard.stale(gen)) return false
        const e = err as { status?: number }
        if (e?.status === 404) {
          setState((s) => ({
            ...s,
            pendingAsk: s.pendingAsk?.askId === askId ? null : s.pendingAsk,
            error: '该提问已超时或已处理',
          }))
          return false
        }
        setState((s) => ({ ...s, error: `回答未送达：${messageOf(err)}，请重试。` }))
        return false
      }
    },
    [scopeGuard.token, scopeGuard.stale],
  )

  const retry = useCallback(
    async (content: string, opts?: ChatOpts): Promise<boolean> => {
      setState((s) => ({ ...s, isStreaming: true, error: null, interrupted: false }))
      return doStream(content, opts)
    },
    [doStream],
  )

  const continueRun = useCallback(
    async (opts?: ChatOpts): Promise<boolean> => {
      setState((s) => ({ ...s, isStreaming: true, error: null, interrupted: false }))
      return doStream('', { ...opts, continue: true })
    },
    [doStream],
  )

  const reopenPermission = useCallback(() => {
    setState((s) => {
      if (!s.permissionTimeout) return s
      return {
        ...s,
        permissionTimeout: null,
        pendingPermission: {
          toolCallId: s.permissionTimeout.toolCallId,
          tool: s.permissionTimeout.tool,
          input: s.permissionTimeout.input,
        },
      }
    })
  }, [])

  const denyTimedOutPermission = useCallback(() => {
    if (denyPendingRef.current) return
    const timedOut = permissionTimeoutRef.current
    if (!timedOut) {
      setState((s) => ({ ...s, permissionTimeout: null }))
      return
    }
    const { toolCallId } = timedOut
    const gen = scopeGuard.token()
    denyPendingRef.current = true
    void agentAPI
      .confirmTool(toolCallId, false)
      .then(
        () => {
          if (scopeGuard.stale(gen)) return
          setState((s) => ({ ...s, permissionTimeout: null }))
        },
        (err) => {
          if (scopeGuard.stale(gen)) return
          const e = err as { status?: number }
          if (e?.status === 404) {
            setState((s) => ({
              ...s,
              permissionTimeout: null,
              error: '权限请求已被处理（可能在其他标签页确认/拒绝）或已中止，工具未执行',
            }))
          } else {
            setState((s) => ({
              ...s,
              error: '权限拒绝没有送达，工具仍在等待你的决定。请重试。',
            }))
          }
        },
      )
      .finally(() => {
        denyPendingRef.current = false
      })
  }, [scopeGuard.token, scopeGuard.stale])

  const finishAttach = useCallback(() => {
    stopPoll()
    attachedRef.current = false
    streamingRef.current = false
    setState((s) => ({
      ...s,
      isStreaming: false,
      attachedRun: false,
      attachError: null,
      pendingPermission: null,
      pendingAsk: null,
      queuedCount: 0,
      permissionTimeout: null,
    }))
    qc.invalidateQueries({ queryKey: sessionMessagesKey(sessionId) })
    qc.invalidateQueries({ queryKey: llmDetailsKey(sessionId) })
    if (projectId) invalidateGitState(qc, projectId)
  }, [qc, sessionId, projectId, stopPoll])

  const syncPendingPermission = useCallback((pending: PendingPermission | null) => {
    setState((s) => {
      if (pending) {
        if (s.pendingPermission?.toolCallId === pending.toolCallId) return s
        if (decidedPermissionRef.current.has(pending.toolCallId)) return s
        return { ...s, pendingPermission: pending }
      }
      return s.pendingPermission ? { ...s, pendingPermission: null } : s
    })
  }, [])

  const syncActiveSubagents = useCallback((incoming: ActiveAgentRun[]) => {
    const active = Array.isArray(incoming) ? incoming : []
    setState((s) => {
      if (active.length === 0 && !s.subagents.some((sub) => sub.status === 'running')) return s
      const byId = new Map(active.map((a) => [a.sessionId, a]))
      let changed = false
      const next = s.subagents.map((sub) => {
        const hit = byId.get(sub.childId)
        if (hit) {
          const updated: typeof sub = {
            ...sub,
            status: 'running',
            ...(hit.model ? { model: hit.model } : {}),
            ...(hit.startedAt !== undefined ? { startedAt: hit.startedAt } : {}),
            ...(hit.currentTool ? { currentTool: hit.currentTool } : {}),
            endedAt: undefined,
          }
          if (
            updated.status !== sub.status ||
            updated.model !== sub.model ||
            updated.startedAt !== sub.startedAt ||
            updated.currentTool !== sub.currentTool ||
            sub.endedAt !== undefined
          ) {
            changed = true
            return updated
          }
        } else if (sub.status === 'running') {
          const stale = sub.startedAt !== undefined && Date.now() - sub.startedAt > 3000
          if (stale) {
            changed = true
            return {
              ...sub,
              status: 'completed' as const,
              endedAt: Date.now(),
              currentTool: undefined,
            }
          }
        }
        return sub
      })
      const additions: typeof s.subagents = active
        .filter((a) => !s.subagents.some((sub) => sub.childId === a.sessionId))
        .map((a) => ({
          childId: a.sessionId,
          agentType: a.agentType ?? 'subagent',
          description: a.agentType ?? 'subagent',
          status: 'running' as const,
          ...(a.model ? { model: a.model } : {}),
          ...(a.startedAt !== undefined ? { startedAt: a.startedAt } : {}),
          ...(a.currentTool ? { currentTool: a.currentTool } : {}),
        }))
      if (additions.length > 0) changed = true
      return changed ? { ...s, subagents: [...next, ...additions] } : s
    })
  }, [])

  const hasRunningSubagent = state.subagents.some((sub) => sub.status === 'running')
  useEffect(() => {
    if (!sessionId) return
    if (!state.isStreaming && !hasRunningSubagent) return
    const poll = () => {
      agentAPI
        .activeSubagents(sessionId)
        .then((res) => {
          if (Array.isArray(res?.active)) syncActiveSubagents(res.active)
        })
        .catch(() => {})
    }
    poll()
    const timer = setInterval(poll, 1500)
    return () => clearInterval(timer)
  }, [sessionId, state.isStreaming, hasRunningSubagent, syncActiveSubagents])

  const syncPendingAsk = useCallback((pending: PendingAsk | null) => {
    setState((s) => {
      if (pending) {
        if (s.pendingAsk?.askId === pending.askId) return s
        return { ...s, pendingAsk: { askId: pending.askId, questions: pending.questions } }
      }
      return s.pendingAsk ? { ...s, pendingAsk: null } : s
    })
  }, [])

  const pollAttachedRun = useCallback(() => {
    stopPoll()
    const token = pollGuard.token()
    const tick = async () => {
      if (pollGuard.stale(token)) return
      try {
        const st = await sessionAPI.status(sessionId)
        if (pollGuard.stale(token)) return
        if (st?._tag === 'running' || st?._tag === 'paused') {
          const paused = st._tag === 'paused'
          setState((s) => ({
            ...s,
            isStreaming: true,
            attachedRun: !paused,
            runPaused: paused,
            runPauseReason: paused ? (st.pauseReason ?? null) : null,
          }))
          const [pend, askPend] = await Promise.all([
            sessionAPI.pendingPermission(sessionId).catch(() => null),
            askAPI.pending(sessionId).catch(() => null),
          ])
          if (pollGuard.stale(token)) return
          if (pend) syncPendingPermission(pend.pending ?? null)
          if (askPend) syncPendingAsk(askPend.pending ?? null)
          pollTimerRef.current = setTimeout(() => void tick(), paused ? 3000 : 2000)
        } else {
          finishAttach()
          if (st?._tag === 'interrupted') {
            setState((s) => ({ ...s, interrupted: true }))
          }
        }
      } catch {
        if (pollGuard.stale(token)) return
        pollTimerRef.current = setTimeout(() => void tick(), 3000)
      }
    }
    pollTimerRef.current = setTimeout(() => void tick(), 2000)
  }, [
    finishAttach,
    sessionId,
    stopPoll,
    syncPendingPermission,
    syncPendingAsk,
    pollGuard.stale,
    pollGuard.token,
  ])

  const attach = useCallback(async () => {
    if (!mountedRef.current || streamingRef.current || attachingRef.current) return
    attachingRef.current = true
    const gen = attachGuard.token()
    try {
      let st: Awaited<ReturnType<typeof sessionAPI.status>>
      try {
        st = await sessionAPI.status(sessionId)
      } catch (err) {
        if (attachGuard.stale(gen)) return
        if (attachAttemptRef.current < ATTACH_MAX_ATTEMPTS) {
          attachAttemptRef.current += 1
          attachTimerRef.current = setTimeout(() => {
            if (attachGuard.stale(gen)) return
            void attachRef.current()
          }, ATTACH_RETRY_DELAY)
          return
        }
        setState((s) => ({
          ...s,
          attachError: messageOfOr(err, '状态检查失败'),
        }))
        return
      }
      if (attachGuard.stale(gen)) return
      if (st?._tag !== 'running' && st?._tag !== 'paused') {
        setState((s) => (s.attachError ? { ...s, attachError: null } : s))
        return
      }
      const paused = st._tag === 'paused'
      const [pend, askPend] = await Promise.all([
        sessionAPI.pendingPermission(sessionId).catch(() => null),
        askAPI.pending(sessionId).catch(() => null),
      ])
      if (attachGuard.stale(gen)) return
      attachAttemptRef.current = 0
      attachedRef.current = true
      streamingRef.current = true
      setState((s) => ({
        ...s,
        isStreaming: true,
        attachedRun: !paused,
        runPaused: paused,
        runPauseReason: paused ? (st.pauseReason ?? null) : null,
        interrupted: false,
        error: null,
        attachError: null,
        ...(pend?.pending ? { pendingPermission: pend.pending, permissionTimeout: null } : {}),
        ...(askPend?.pending ? { pendingAsk: askPend.pending } : {}),
      }))
      pollAttachedRun()
    } finally {
      attachingRef.current = false
    }
  }, [pollAttachedRun, sessionId, attachGuard.token, attachGuard.stale])
  attachRef.current = attach

  const retryAttach = useCallback(() => {
    attachAttemptRef.current = 0
    if (attachTimerRef.current) {
      clearTimeout(attachTimerRef.current)
      attachTimerRef.current = null
    }
    void attach()
  }, [attach])

  useEffect(() => {
    return subscribeChannel<RunStateMessage>(RUN_CHANNEL, (msg) => {
      if (!msg || msg.from === TAB_ID || msg.sessionId !== sessionId) return
      if (msg.active) {
        void attach()
      } else if (attachedRef.current) {
        finishAttach()
      }
    })
  }, [sessionId, attach, finishAttach])

  const clearInterrupted = useCallback(() => {
    setState((s) => ({ ...s, interrupted: false }))
  }, [])

  const clearRunPaused = useCallback(() => {
    setState((s) => ({ ...s, runPaused: false, runPauseReason: null }))
  }, [])

  const clearCompactionNotice = useCallback(() => {
    setState((s) => ({ ...s, compactionNotice: null }))
  }, [])

  const reset = useCallback(() => setState(INITIAL), [])

  return {
    ...state,
    lastFailure: lastFailureRef,
    sendMessage,
    abort,
    steer,
    confirm,
    answerAsk,
    confirmBreak,
    cancelBreak,
    confirmTrust,
    cancelTrust,
    retry,
    continueRun,
    reopenPermission,
    denyTimedOutPermission,
    clearInterrupted,
    clearRunPaused,
    clearCompactionNotice,
    attach,
    retryAttach,
    reset,
  }
}
