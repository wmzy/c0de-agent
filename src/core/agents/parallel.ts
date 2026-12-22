interface ParallelResult<R> {
  results: (R | undefined)[]
  aborted: boolean
}

async function mapWithConcurrencyLimit<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  signal?: AbortSignal,
): Promise<ParallelResult<R>> {
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results: (R | undefined)[] = new Array(items.length)
  let nextIndex = 0
  const abortController = new AbortController()
  const workerSignal = signal
    ? AbortSignal.any([signal, abortController.signal])
    : abortController.signal

  async function worker(): Promise<void> {
    while (true) {
      if (workerSignal.aborted) return
      const idx = nextIndex++
      if (idx >= items.length) return
      const item = items[idx]
      results[idx] = await fn(item as T, idx, workerSignal)
    }
  }

  const workers = Array.from({ length: limit }, () => worker())
  try {
    await Promise.all(workers)
  } catch (e) {
    abortController.abort()
    throw e
  }

  return { results, aborted: signal?.aborted ?? false }
}

export type { ParallelResult }
export { mapWithConcurrencyLimit }
