import type { AgentEvent } from '@shared/types/agent.js'
import { apiError, getAuthToken, responseToAPIError } from '@/services/api.js'

export type ChatRequestOptions = {
  provider?: string
  model?: string
  tools?: string[]
  agent?: string
  agents?: string[]
  images?: Array<{ mediaType: string; data: string }>
  files?: string[]
  confirmSegmentBreak?: boolean
  continue?: boolean
}

export function parseSSEFrame(frame: string): AgentEvent | null {
  const lines = frame.split('\n')
  const dataLines = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart())
  if (dataLines.length === 0) return null
  try {
    return JSON.parse(dataLines.join('\n')) as AgentEvent
  } catch {
    return null
  }
}

export function consumeSSEBuffer(
  buffer: string,
  flush = false,
): { events: AgentEvent[]; rest: string } {
  const events: AgentEvent[] = []
  let remaining = buffer.replace(/\r\n/g, '\n')
  let sep = remaining.indexOf('\n\n')
  while (sep !== -1) {
    const frame = remaining.slice(0, sep)
    const evt = parseSSEFrame(frame)
    if (evt) events.push(evt)
    remaining = remaining.slice(sep + 2)
    sep = remaining.indexOf('\n\n')
  }
  if (flush && remaining.trim().length > 0) {
    const evt = parseSSEFrame(remaining)
    if (evt) events.push(evt)
    remaining = ''
  }
  return { events, rest: remaining }
}

async function queueChatMessage(
  sessionId: string,
  message: string,
  opts?: ChatRequestOptions,
): Promise<{ queued: boolean; position?: number }> {
  const token = getAuthToken()
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      sessionId,
      ...(message !== '' ? { message } : {}),
      ...opts,
      queue: true,
    }),
  })
  if (!response.ok) {
    const err = await responseToAPIError(response)
    throw apiError(err)
  }
  return (await response.json()) as { queued: boolean; position?: number }
}

async function sendChatMessage(
  sessionId: string,
  message: string,
  onEvent: (event: AgentEvent) => void,
  signal?: AbortSignal,
  opts?: ChatRequestOptions,
): Promise<{ done: boolean }> {
  const controller = new AbortController()
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  }

  const token = getAuthToken()
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ sessionId, ...(message !== '' ? { message } : {}), ...opts }),
    signal: controller.signal,
  })

  if (!response.ok) {
    const err = await responseToAPIError(response)
    if (response.status === 401) {
      throw apiError({
        ...err,
        message: `${err.message}（认证失败，请从 serve 输出的 URL 重新进入）`,
      })
    }
    throw err
  }

  const reader = response.body?.getReader()
  if (!reader) return { done: false }
  const decoder = new TextDecoder()
  let buffer = ''
  let doneReceived = false

  let watchdog: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  try {
    while (true) {
      if (watchdog) clearTimeout(watchdog)
      watchdog = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 90_000)
      const { done, value } = await reader.read()
      if (done) {
        buffer += decoder.decode()
        const { events } = consumeSSEBuffer(buffer, true)
        for (const evt of events) {
          if (evt._tag === 'done') doneReceived = true
          onEvent(evt)
        }
        break
      }
      buffer += decoder.decode(value, { stream: true })
      const { events, rest } = consumeSSEBuffer(buffer)
      buffer = rest
      for (const evt of events) {
        if (evt._tag === 'done') doneReceived = true
        onEvent(evt)
      }
    }
  } catch (err) {
    if (timedOut) return { done: false }
    throw err
  } finally {
    if (watchdog) clearTimeout(watchdog)
  }

  return { done: doneReceived }
}

export { queueChatMessage, sendChatMessage }
