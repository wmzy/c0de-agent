import { useCallback, useEffect, useState } from 'react'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { agentAPI } from '@/services/agent.js'
import { messageOfOr } from '@/utils/errors.js'

export function useAgent(sessionId: string) {
  const [busy, setBusy] = useState(false)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scopeGuard = useScopeGuard(sessionId)

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId 只是触发条件（切会话即复位），不参与本 effect 的计算
  useEffect(() => {
    setBusy(false)
    setPaused(false)
    setError(null)
  }, [sessionId])

  const run = useCallback(
    async <T>(fn: (isStale: () => boolean) => Promise<T>): Promise<T | undefined> => {
      const gen = scopeGuard.token()
      const isStale = () => scopeGuard.stale(gen)
      setBusy(true)
      setError(null)
      try {
        return await fn(isStale)
      } catch (e) {
        if (isStale()) return undefined
        setError(messageOfOr(e, '操作失败，请重试'))
        return undefined
      } finally {
        if (!isStale()) setBusy(false)
      }
    },
    [scopeGuard.token, scopeGuard.stale],
  )

  return {
    busy,
    paused,
    error,
    abort: () => run(() => agentAPI.abort(sessionId)),
    pause: () =>
      run(async (isStale) => {
        const res = await agentAPI.pause(sessionId)
        if (isStale()) return
        if (!res.paused) {
          setPaused(false)
          setError('没有可暂停的运行——对话可能已经结束或尚未开始')
          return
        }
        setPaused(true)
      }),
    resume: () =>
      run(async (isStale) => {
        const res = await agentAPI.resume(sessionId)
        if (isStale()) return false
        if (!res.resumed) {
          setPaused(true)
          setError('没有可恢复的运行——对话可能已经结束或尚未开始')
          return false
        }
        setPaused(false)
        return true
      }),
    resetPaused: () => setPaused(false),
    steer: (message: string) => run(() => agentAPI.steer(sessionId, message)),
    confirmTool: (toolCallId: string, approved: boolean) =>
      run(() => agentAPI.confirmTool(toolCallId, approved)),
  }
}
