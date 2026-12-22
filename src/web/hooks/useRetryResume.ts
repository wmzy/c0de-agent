import type { Message } from '@shared/types/message.js'
import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatActions, ChatState } from '@/hooks/chatState.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { sessionAPI, sessionMessagesKey, sessionMetaKey } from '@/services/session.js'
import { messageOf } from '@/utils/errors.js'

export function useRetryResume({
  sessionId,
  chat,
  qc,
  selection,
  agentName,
  onResumeStart,
}: {
  sessionId: string
  chat: ChatState & ChatActions
  qc: QueryClient
  selection: { provider: string; model: string }
  agentName: string
  onResumeStart: () => void
}) {
  const resendRef = useRef(false)
  const [resendPending, setResendPending] = useState(false)

  const [resendError, setResendError] = useState<string | null>(null)

  const scopeGuard = useScopeGuard(sessionId)

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId 只是复位的触发条件，不参与计算
  useEffect(() => {
    setResendError(null)
  }, [sessionId])

  const runResend = useCallback(
    async (label: string, run: (isStale: () => boolean) => Promise<void>) => {
      if (resendRef.current) return
      const gen = scopeGuard.token()
      const isStale = () => scopeGuard.stale(gen)
      resendRef.current = true
      setResendPending(true)
      setResendError(null)
      try {
        await run(isStale)
      } catch (e) {
        if (!isStale()) setResendError(`${label}失败：${messageOf(e)}`)
      } finally {
        resendRef.current = false
        setResendPending(false)
      }
    },
    [scopeGuard],
  )

  const handleResume = () =>
    runResend('恢复对话', async (isStale) => {
      const msgs = await sessionAPI.messages(sessionId)
      if (isStale()) return
      onResumeStart()
      chat.clearInterrupted()
      chat.reset()
      qc.setQueryData(sessionMessagesKey(sessionId), msgs)
      const session = await sessionAPI.get(sessionId)
      if (isStale()) return
      const lr = session.metadata.lastRun
      await chat.continueRun({
        ...(lr?.provider ? { provider: lr.provider } : { provider: selection.provider }),
        ...(lr?.model ? { model: lr.model } : { model: selection.model }),
        ...(lr?.agentName ? { agent: lr.agentName } : { agent: agentName }),
      })
      if (isStale()) return
      qc.invalidateQueries({ queryKey: sessionMetaKey(sessionId) })
    })

  const handleRetryLast = () =>
    runResend('重试', async (isStale) => {
      const msgs = await sessionAPI.messages(sessionId)
      if (isStale()) return
      const prompt = findLastPrompt(msgs, -1)
      if (!prompt) {
        setResendError('重试失败：没有可重发的用户消息。')
        return
      }
      await retryPrompt(prompt, isStale)
    })

  const findLastPrompt = (
    msgs: Message[],
    afterIdx: number,
  ): { text: string; images: Array<{ mediaType: string; data: string }> } | null => {
    for (let i = msgs.length - 1; i > afterIdx; i--) {
      const m = msgs[i]
      if (m?.role !== 'user') continue
      const images = m.content
        .filter((p): p is { _tag: 'image'; mediaType: string; data: string } => p._tag === 'image')
        .map((p) => ({ mediaType: p.mediaType, data: p.data }))
      const text = m.content
        .filter((p): p is { _tag: 'text'; text: string } => p._tag === 'text')
        .map((p) => p.text)
        .join('')
      if (text.length === 0 && images.length === 0) continue
      return { text, images }
    }
    return null
  }

  const retryPrompt = async (
    prompt: {
      text: string
      images: Array<{ mediaType: string; data: string }>
    },
    isStale: () => boolean,
  ) => {
    const session = await sessionAPI.get(sessionId)
    if (isStale()) return
    const lr = session.metadata.lastRun
    await chat.retry(prompt.text, {
      ...(lr?.provider ? { provider: lr.provider } : { provider: selection.provider }),
      ...(lr?.model ? { model: lr.model } : { model: selection.model }),
      ...(lr?.agentName ? { agent: lr.agentName } : { agent: agentName }),
      ...(prompt.images.length > 0 ? { images: prompt.images } : {}),
    })
  }

  return {
    handleResume,
    handleRetryLast,
    resendPending,
    resendError,
    clearResendError: () => setResendError(null),
  }
}
