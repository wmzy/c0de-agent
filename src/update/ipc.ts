import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { getLogger } from '../core/logger.js'
import { timingSafeEqualString } from '../shared/utils/constant-time.js'
import { errorMessage } from '../shared/utils/string.js'

const ipcLogger = getLogger('update')

type HandoffServer = {
  port: number
  close: () => Promise<void>
}

type HandoffOptions = {
  expectedToken?: string
  verify?: (token: string | undefined) => boolean
  exitAfterResponse?: boolean
  onConfirm?: () => void | Promise<void>
}

type HandoffError = Error & { kind: 'connect' | 'http'; status?: number }

const HANDOFF_FETCH_TIMEOUT_MS = 10_000

function createHandoffServer(
  onHandoff: () => Promise<void>,
  opts: HandoffOptions = {},
): Promise<HandoffServer> {
  return new Promise((resolve, reject) => {
    const expected =
      opts.expectedToken && opts.expectedToken.length > 0 ? `Bearer ${opts.expectedToken}` : ''
    const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method === 'POST' && (req.url === '/handoff' || req.url === '/handoff-confirm')) {
        const authorized = opts.verify
          ? opts.verify(req.headers.authorization?.replace(/^Bearer\s+/i, ''))
          : expected.length > 0
            ? timingSafeEqualString(req.headers.authorization, expected)
            : true
        if (!authorized) {
          res.writeHead(401, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: 'unauthorized' }))
          return
        }
        if (req.url === '/handoff-confirm') {
          try {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ ok: true }))
            if (opts.onConfirm) {
              await opts.onConfirm()
            } else {
              setTimeout(() => process.exit(0), 250)
            }
          } catch (error) {
            ipcLogger.error(`[handoff] confirm handler failed: ${errorMessage(error)}`)
          }
          return
        }
        try {
          await onHandoff()
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true }))
          if (opts.exitAfterResponse) {
            setTimeout(() => process.exit(0), 250)
          }
        } catch (error) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: String(error) }))
          ipcLogger.error(
            `[handoff] onHandoff failed, keeping process alive: ${errorMessage(error)}`,
          )
        }
        return
      }
      res.writeHead(404)
      res.end()
    }
    const server: Server = createServer(handler)
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({
        port,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res())
          }),
      })
    })
  })
}

async function requestHandoff(
  port: number,
  host = '127.0.0.1',
  token?: string,
  timeoutMs = HANDOFF_FETCH_TIMEOUT_MS,
): Promise<void> {
  let res: Response
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    res = await fetch(`http://${host}:${port}/handoff`, {
      method: 'POST',
      signal,
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    })
  } catch (err) {
    if (signal.aborted) {
      const error = new Error(
        `handoff timeout: ${host}:${port} 在 ${timeoutMs / 1000}s 内未响应（旧实例可能已挂死，请手动结束后重试）`,
      ) as HandoffError
      error.kind = 'http'
      throw error
    }
    const error = new Error(`handoff connect failed: ${errorMessage(err)}`) as HandoffError
    error.kind = 'connect'
    throw error
  }
  if (!res.ok) {
    const error = new Error(`handoff failed: HTTP ${res.status}`) as HandoffError
    error.kind = 'http'
    error.status = res.status
    throw error
  }
}

async function confirmHandoff(
  port: number,
  host = '127.0.0.1',
  token?: string,
  timeoutMs = HANDOFF_FETCH_TIMEOUT_MS,
): Promise<void> {
  try {
    await fetch(`http://${host}:${port}/handoff-confirm`, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    })
  } catch {}
}

export type { HandoffError, HandoffOptions, HandoffServer }
export { confirmHandoff, createHandoffServer, requestHandoff }
