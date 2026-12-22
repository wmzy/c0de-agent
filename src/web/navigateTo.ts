import type { RouterInstance } from '@native-router/core'
import { navigate } from '@native-router/core'
import type { RouteParams } from '@native-router/react'

import type { AppPaths } from '@/routes.js'

type NavigateArgs<P extends AppPaths> =
  Record<never, never> extends RouteParams<P>
    ? [opts?: { search?: string }]
    : [opts: { params: NoInfer<RouteParams<P>>; search?: string }]

function interpolatePath(pattern: string, params: Record<string, string | string[]>): string {
  return pattern.replace(/\\.|[:*]([A-Za-z_$][A-Za-z0-9_$]*)/g, (match, name?: string) => {
    if (name === undefined) return match
    const value = params[name]
    if (value === undefined || value.length === 0) {
      throw new Error(`Missing param "${name}" for the path pattern "${pattern}"`)
    }
    return (Array.isArray(value) ? value : [value]).map(encodeURIComponent).join('/')
  })
}

function appendSearch(to: string, search: string | undefined): string {
  if (!search) return to
  return `${to}${to.includes('?') ? '&' : '?'}${search}`
}

export function navigateTo<P extends AppPaths>(
  // biome-ignore lint/suspicious/noExplicitAny: 路由实例视图层类型无共享约束，painless 同款
  router: RouterInstance<any>,
  path: P,
  ...args: NavigateArgs<P>
): void {
  const { params, search } = (args[0] ?? {}) as {
    params?: Record<string, string | string[]>
    search?: string
  }
  const href = appendSearch(interpolatePath(path, params ?? {}), search)
  void navigate(router, href).catch(() => undefined)
}
