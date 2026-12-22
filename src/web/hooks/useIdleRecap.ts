import { useEffect, useRef, useState } from 'react'
import { assistAPI } from '@/services/assist.js'

type UseIdleRecapOptions = {
  sessionId?: string
  enabled: boolean
  idleSeconds: number
  isStreaming: boolean
  hasMessages: boolean
  composerEmpty: boolean
}

export function useIdleRecap(options: UseIdleRecapOptions) {
  const { sessionId, enabled, idleSeconds, isStreaming, hasMessages, composerEmpty } = options
  const [recap, setRecap] = useState<string | null>(null)
  const triggeredForRef = useRef<string | null>(null)
  const genRef = useRef(0)

  useEffect(() => {
    const gen = ++genRef.current
    const active = !!sessionId && enabled && hasMessages && !isStreaming && composerEmpty
    if (!active) {
      setRecap(null)
      return
    }
    if (triggeredForRef.current === sessionId) return
    const timer = setTimeout(() => {
      triggeredForRef.current = sessionId ?? null
      assistAPI
        .recap(sessionId as string)
        .then((res) => {
          if (gen !== genRef.current) return
          setRecap(res.recap)
        })
        .catch(() => {})
    }, Math.max(1, idleSeconds) * 1000)
    return () => clearTimeout(timer)
  }, [sessionId, enabled, idleSeconds, isStreaming, hasMessages, composerEmpty])

  return { recap }
}

export type { UseIdleRecapOptions }
