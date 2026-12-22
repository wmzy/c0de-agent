import type { SSEStreamingApi } from 'hono/streaming'
import type { CommandResult } from '../../core/types.js'
import { readableErrorMessage } from '../../shared/utils/string.js'

const SSE_HEARTBEAT_INTERVAL_MS = 30_000

function startHeartbeat(stream: SSEStreamingApi): () => void {
  const timer = setInterval(() => {
    stream.writeSSE({ event: 'heartbeat', data: '' }).catch(() => {})
  }, SSE_HEARTBEAT_INTERVAL_MS)
  return () => clearInterval(timer)
}

export async function emitSseError(
  stream: SSEStreamingApi,
  err: unknown,
  opts: { flat?: boolean; swallow?: boolean } = {},
): Promise<void> {
  const message = readableErrorMessage(err)
  const data = JSON.stringify(
    opts.flat
      ? { _tag: 'error', message }
      : { _tag: 'error', error: { _tag: 'unexpected', message } },
  )
  const write = stream.writeSSE({ event: 'error', data })
  if (opts.swallow) {
    await write.catch(() => {})
    return
  }
  await write
}

export async function emitSseDone(
  stream: SSEStreamingApi,
  opts: { swallow?: boolean } = {},
): Promise<void> {
  const write = stream.writeSSE({ event: 'done', data: JSON.stringify({ _tag: 'done' }) })
  if (opts.swallow) {
    await write.catch(() => {})
    return
  }
  await write
}

export async function emitSseEvent(
  stream: SSEStreamingApi,
  event: string,
  payload: unknown,
): Promise<void> {
  try {
    await stream.writeSSE({ event, data: JSON.stringify(payload) })
  } catch {}
}

export function commandResultText(result: CommandResult): string {
  return result._tag === 'success' ? result.message : result._tag === 'text' ? result.text : ''
}

export async function emitSseText(stream: SSEStreamingApi, text: string): Promise<void> {
  await stream.writeSSE({ event: 'text_delta', data: JSON.stringify({ _tag: 'text_delta', text }) })
  await emitSseDone(stream)
}
export { SSE_HEARTBEAT_INTERVAL_MS, startHeartbeat }
