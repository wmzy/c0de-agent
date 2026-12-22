import { useEffect, useRef, useState } from 'react'
import { assistAPI } from '@/services/assist.js'

type UsePromptPredictionOptions = {
  sessionId?: string
  enabled: boolean
  isEmpty: boolean
  isStreaming: boolean
  hasMessages: boolean
}

const PREDICTION_DEBOUNCE_MS = 800

export function usePromptPrediction(options: UsePromptPredictionOptions) {
  const { sessionId, enabled, isEmpty, isStreaming, hasMessages } = options
  const [prediction, setPrediction] = useState<string | null>(null)
  const dismissedGenRef = useRef(0)

  useEffect(() => {
    const active = !!sessionId && enabled && isEmpty && !isStreaming && hasMessages
    if (!active) {
      setPrediction(null)
      return
    }
    const gen = ++dismissedGenRef.current
    const timer = setTimeout(() => {
      assistAPI
        .predictPrompt(sessionId as string)
        .then((res) => {
          if (gen !== dismissedGenRef.current) return
          setPrediction(res.prediction)
        })
        .catch(() => {})
    }, PREDICTION_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [sessionId, enabled, isEmpty, isStreaming, hasMessages])

  const clear = () => {
    dismissedGenRef.current += 1
    setPrediction(null)
  }

  return { prediction, clearPrediction: clear }
}

export { PREDICTION_DEBOUNCE_MS }
