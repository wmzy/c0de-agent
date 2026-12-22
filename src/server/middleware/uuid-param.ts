import type { Context } from 'hono'
import { isUuid } from '../../shared/utils/string.js'
import { apiError } from './error.js'

function uuidParamOr404(
  c: Context,
  param: string,
  code: string,
  message: string,
): Response | undefined {
  if (!isUuid(c.req.param(param) ?? '')) {
    return apiError(c, 404, code, message)
  }
  return undefined
}

function uuidParamGuard(
  param: string,
  code: string,
  message: string,
): (c: Context, next: () => Promise<void>) => Promise<Response | undefined> {
  return async (c, next) => {
    const bad = uuidParamOr404(c, param, code, message)
    if (bad) return bad
    await next()
  }
}

export { uuidParamGuard, uuidParamOr404 }
