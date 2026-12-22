import type { QueryClient } from '@tanstack/react-query'
import { useMutation } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ShakeModeValue } from '@/components/session/ShakeContext.js'
import { useScopeGuard } from '@/hooks/useScopeGuard.js'
import { sessionAPI, sessionArchivesPrefix, sessionMessagesKey } from '@/services/session.js'
import type { Message, ShakeRegionView } from '@/types/index.js'
import { messageOfOr } from '@/utils/errors.js'

export function useShake(sessionId: string, messages: Message[], qc: QueryClient) {
  const [shakeMode, setShakeMode] = useState(false)
  const [shakeRegions, setShakeRegions] = useState<ShakeRegionView[]>([])
  const [shakeSelected, setShakeSelected] = useState<Set<string>>(new Set())
  const [shakeError, setShakeError] = useState<string | null>(null)
  const scopeGuard = useScopeGuard(sessionId)
  const shakeMutation = useMutation({
    mutationFn: ({ sessionId: sid, regionIds }: { sessionId: string; regionIds: string[] }) =>
      sessionAPI.shakeApply(sid, regionIds),
    onMutate: () => ({ scope: scopeGuard.token() }),
    onSuccess: (_data, variables, ctx) => {
      if (!ctx || scopeGuard.stale(ctx.scope)) return
      setShakeError(null)
      qc.invalidateQueries({ queryKey: sessionMessagesKey(variables.sessionId) })
      qc.invalidateQueries({ queryKey: sessionArchivesPrefix(variables.sessionId) })
      exitShakeMode()
    },
    onError: (error: unknown, _variables, ctx) => {
      if (!ctx || scopeGuard.stale(ctx.scope)) return
      setShakeError(messageOfOr(error, '提交失败，被选中的区域没有裁掉。'))
    },
  })

  const exitShakeMode = () => {
    setShakeMode(false)
    setShakeRegions([])
    setShakeSelected(new Set())
    setShakeError(null)
  }

  const handleShakeOpen = async () => {
    setShakeError(null)
    const scope = scopeGuard.token()
    try {
      const result = await sessionAPI.shakePreview(sessionId)
      if (scopeGuard.stale(scope)) return
      setShakeRegions(result.regions)
      setShakeSelected(
        new Set(result.regions.filter((r) => r.isAfterProtectWindow).map((r) => r.id)),
      )
      setShakeMode(true)
    } catch (error) {
      if (scopeGuard.stale(scope)) return
      setShakeError(messageOfOr(error, '无法读取可裁剪的区域，Shake 未打开。'))
    }
  }

  const shakeToggle = useCallback((id: string) => {
    setShakeSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId 只是复位的触发条件，不参与计算
  useEffect(() => {
    setShakeMode(false)
    setShakeRegions([])
    setShakeSelected(new Set())
    setShakeError(null)
  }, [sessionId])

  const regionsByMessage = useMemo(() => {
    const callIdToMsgId = new Map<string, string>()
    for (const m of messages) {
      for (const part of m.content) {
        if (part._tag === 'tool_call') callIdToMsgId.set(part.id, m.id)
      }
    }
    const map = new Map<string, ShakeRegionView[]>()
    for (const r of shakeRegions) {
      const targetMsgId =
        r.kind === 'toolResult' && r.toolCallId
          ? (callIdToMsgId.get(r.toolCallId) ?? r.messageId)
          : r.messageId
      const list = map.get(targetMsgId) ?? []
      list.push(r)
      map.set(targetMsgId, list)
    }
    return map
  }, [shakeRegions, messages])

  const shakeContextValue: ShakeModeValue = useMemo(
    () => ({
      enabled: shakeMode,
      regionsByMessage,
      selected: shakeSelected,
      onToggle: shakeToggle,
    }),
    [shakeMode, regionsByMessage, shakeSelected, shakeToggle],
  )

  const shakeSelectedTokens = shakeRegions
    .filter((r) => shakeSelected.has(r.id))
    .reduce((sum, r) => sum + r.tokens, 0)

  return {
    shakeMode,
    shakeRegions,
    shakeSelected,
    setShakeSelected,
    shakeMutation,
    shakeError,
    exitShakeMode,
    handleShakeOpen,
    shakeContextValue,
    shakeSelectedTokens,
  }
}
