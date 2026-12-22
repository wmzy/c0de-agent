import type { Context, MiddlewareHandler } from 'hono'
import { isAllowedOrigin } from './cors.js'
import { apiError } from './error.js'

export type AuthOptions = {
  publicPaths?: string[]
  verify?: (token: string | undefined) => boolean
  allowedOrigins?: string[]
  queryTokenPath?: (path: string) => boolean
  localToken?: string
  localTokenPath?: (path: string) => boolean
}

export function createAuthMiddleware(
  token: string | undefined,
  opts: AuthOptions = {},
): MiddlewareHandler {
  const expected = token && token.length > 0 ? `Bearer ${token}` : ''
  const publicPaths = new Set(opts.publicPaths ?? ['/api/health'])
  const queryTokenPath = opts.queryTokenPath
  return async (c: Context, next: () => Promise<void>) => {
    if (!expected && !opts.verify) {
      const method = c.req.method
      const stateChanging = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS'
      if (stateChanging) {
        const origin = c.req.header('Origin') ?? ''
        if (origin.length > 0 && !isAllowedOrigin(origin, opts.allowedOrigins)) {
          return apiError(
            c,
            403,
            'ORIGIN_FORBIDDEN',
            'Cross-origin write rejected while authentication is disabled',
          )
        }
      }
      await next()
      return
    }
    if (publicPaths.has(c.req.path)) {
      await next()
      return
    }
    const headerAuth = c.req.header('Authorization') ?? ''
    const presented = headerAuth.replace(/^Bearer\s+/i, '')
    const localOk =
      !!opts.localToken &&
      opts.localToken.length > 0 &&
      presented === opts.localToken &&
      (opts.localTokenPath?.(c.req.path) ?? true)
    let ok = localOk || (opts.verify ? opts.verify(presented) : headerAuth === expected)
    if (!ok && queryTokenPath?.(c.req.path)) {
      const queryToken = c.req.query('token') ?? ''
      ok = opts.verify ? opts.verify(queryToken) : `Bearer ${queryToken}` === expected
    }
    if (!ok) {
      return apiError(c, 401, 'UNAUTHORIZED', 'Missing or invalid bearer token')
    }
    await next()
  }
}
