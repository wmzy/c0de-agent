import { clampTimerDelay } from '../shared/timer.js'
import type { UpdateCheckResult } from './version.js'
import { getCurrentVersion } from './version.js'

type UpdateSchedulerOptions = {
  checkFn: () => Promise<UpdateCheckResult>
  intervalMs?: number
  initialDelayMs?: number
  onUpdate?: (result: UpdateCheckResult) => void
}

type UpdateScheduler = {
  start(): void
  stop(): void
  checkNow(): Promise<UpdateCheckResult>
  getLastResult(): UpdateCheckResult | null
}

const DEFAULT_INTERVAL_MS = 60 * 60 * 1000
const DEFAULT_INITIAL_DELAY_MS = 10_000

function createUpdateScheduler(opts: UpdateSchedulerOptions): UpdateScheduler {
  const intervalMs = clampTimerDelay(opts.intervalMs, DEFAULT_INTERVAL_MS, 1)
  const initialDelayMs = clampTimerDelay(opts.initialDelayMs, DEFAULT_INITIAL_DELAY_MS, 0)
  let intervalId: ReturnType<typeof setInterval> | null = null
  let initialId: ReturnType<typeof setTimeout> | null = null
  let lastResult: UpdateCheckResult | null = null
  let started = false

  async function runOnce(): Promise<UpdateCheckResult> {
    let r: UpdateCheckResult
    try {
      r = await opts.checkFn()
    } catch {
      const v = getCurrentVersion()
      lastResult = { hasUpdate: false, currentVersion: v, latestVersion: v, checkError: true }
      return lastResult
    }
    lastResult = r
    if (opts.onUpdate) opts.onUpdate(r)
    return r
  }

  return {
    start(): void {
      if (started) return
      started = true
      initialId = setTimeout(() => {
        void runOnce()
        intervalId = setInterval(() => void runOnce(), intervalMs)
      }, initialDelayMs)
    },
    stop(): void {
      if (initialId !== null) {
        clearTimeout(initialId)
        initialId = null
      }
      if (intervalId !== null) {
        clearInterval(intervalId)
        intervalId = null
      }
      started = false
    },
    checkNow(): Promise<UpdateCheckResult> {
      return runOnce()
    },
    getLastResult(): UpdateCheckResult | null {
      return lastResult
    },
  }
}

export type { UpdateScheduler, UpdateSchedulerOptions }
export { createUpdateScheduler }
