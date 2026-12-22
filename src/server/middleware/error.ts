import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { APIErrorBody } from '../types.js'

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
  const message = err.message || 'Internal server error'
  return c.json<APIErrorBody>({ error: { code: 'INTERNAL', message } }, 500)
}

export { apiError, errorHandler }
