export const MAX_TIMER_MS = 2_147_483_647

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export function clampTimerDelay(
  ms: number | undefined,
  fallback: number,
  minInclusive?: number,
): number
export function clampTimerDelay(
  ms: number | undefined,
  fallback: number | null,
  minInclusive?: number,
): number | null
export function clampTimerDelay(
  ms: number | undefined,
  fallback: number | null,
  minInclusive = 0,
): number | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < minInclusive) return fallback
  return Math.min(ms, MAX_TIMER_MS)
}
