import type { Context, MiddlewareHandler } from 'hono'

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/

export function isLocalOrigin(origin: string): boolean {
  if (!origin) return false
  return LOCAL_ORIGIN.test(origin)
}

export function isAllowedOrigin(origin: string, allowedOrigins?: string[]): boolean {
  if (isLocalOrigin(origin)) return true
  return allowedOrigins?.includes(origin) ?? false
}

export type CORSOptions = {
  allowedOrigins?: string[]
}

export function createCORSMiddleware(opts: CORSOptions = {}): MiddlewareHandler {
  const extra = new Set(opts.allowedOrigins ?? [])
  return async (c: Context, next: () => Promise<void>) => {
    const origin = c.req.header('Origin') ?? ''
    const allowed = isLocalOrigin(origin) || extra.has(origin)
    if (origin.length > 0 && allowed) {
      c.header('Access-Control-Allow-Origin', origin)
      c.header('Vary', 'Origin')
    }
    if (c.req.method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
      c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
      c.header('Access-Control-Max-Age', '86400')
      return c.body(null, 204)
    }
    await next()
  }
}
