import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { getLogger } from '../../core/logger.js'
import type { APIErrorBody } from '../types.js'

const logger = getLogger('server.http')

function apiError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  details?: Record<string, unknown>,
) {
  return c.json<APIErrorBody>({ error: { code, message, ...(details ? { details } : {}) } }, status)
}

function errorHandler(err: Error, c: Context): Response {
  const requestId = c.get('requestId') as string | undefined
  logger.error(
    JSON.stringify({
      requestId: requestId ?? null,
      method: c.req.method,
      path: c.req.path,
      status: 500,
      name: err.name,
      message: err.message,
      stack: err.stack,
    }),
  )
  return c.json<APIErrorBody>(
    { error: { code: 'INTERNAL', message: 'Internal server error' } },
    500,
  )
}

export { apiError, errorHandler }
