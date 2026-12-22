export type PendingRequest = {
  resolve: (result: unknown) => void
  reject: (err: Error) => void
}

export type PendingRequests = {
  settle: (id: number, fn: (p: PendingRequest) => void) => void
  add: (id: number, handlers: PendingRequest, opts: { timeoutMs: number; name: string }) => void
  failAll: (message: string) => void
}

export function createPendingRequests(label: string): PendingRequests {
  const pending = new Map<number, PendingRequest & { timer?: ReturnType<typeof setTimeout> }>()

  const settle = (id: number, fn: (p: PendingRequest) => void): void => {
    const p = pending.get(id)
    if (!p) return
    if (p.timer) clearTimeout(p.timer)
    pending.delete(id)
    fn(p)
  }

  return {
    settle,
    add(id, { resolve, reject }, { timeoutMs, name }) {
      const timer =
        timeoutMs > 0
          ? setTimeout(
              () =>
                settle(id, (p) =>
                  p.reject(new Error(`${label} request "${name}" timed out after ${timeoutMs}ms`)),
                ),
              timeoutMs,
            )
          : undefined
      pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) })
    },
    failAll(message) {
      for (const id of Array.from(pending.keys())) {
        settle(id, (p) => p.reject(new Error(message)))
      }
    },
  }
}
