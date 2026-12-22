import { randomUUID } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import { getLogger } from '../../core/logger.js'

const logger = getLogger('server.http')

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/

function createRequestLogMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const incoming = c.req.header('x-request-id')
    const requestId = incoming && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID()
    c.set('requestId', requestId)
    c.header('x-request-id', requestId)
    const startedAt = Date.now()
    let status = 500
    try {
      await next()
      status = c.res.status
    } finally {
      logger.info(
        JSON.stringify({
          requestId,
          method: c.req.method,
          path: c.req.path,
          status,
          durationMs: Date.now() - startedAt,
        }),
      )
    }
  }
}

export { createRequestLogMiddleware }
