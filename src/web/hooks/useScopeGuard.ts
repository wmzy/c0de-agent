import { useMemo, useRef } from 'react'

export type ScopeGuard = {
  token: () => number
  stale: (t: number) => boolean
  invalidate: () => void
}

export function useScopeGuard(): ScopeGuard
export function useScopeGuard<T>(scope: T): ScopeGuard
export function useScopeGuard<T>(...args: [scope?: T]): ScopeGuard {
  const genRef = useRef(0)
  const prevRef = useRef<{ has: boolean; value: T | undefined }>({ has: false, value: undefined })
  if (args.length > 0) {
    const scope = args[0]
    const prev = prevRef.current
    if (!prev.has) {
      prevRef.current = { has: true, value: scope }
    } else if (!Object.is(prev.value, scope)) {
      prevRef.current = { has: true, value: scope }
      genRef.current += 1
    }
  }
  return useMemo(
    () => ({
      token: () => genRef.current,
      stale: (t: number) => genRef.current !== t,
      invalidate: () => {
        genRef.current += 1
      },
    }),
    [],
  )
}
