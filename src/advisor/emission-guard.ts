import type { AdvisorSeverity } from './types.js'

export function normalizeAdvisorNote(note: string): string {
  return note
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const SUPPRESSED_NORMALIZED_PHRASES: Record<string, true> = {
  stop: true,
  'stop here': true,
  'stop now': true,
  halt: true,
  abort: true,
  done: true,
  'task done': true,
  'task complete': true,
  complete: true,
  finished: true,
  ok: true,
  okay: true,
  'ok done': true,
  'no issue': true,
  'no issues': true,
  'no issue continue': true,
  'no concerns': true,
  'no concern': true,
  'nothing to add': true,
  'nothing to flag': true,
  'nothing to report': true,
  'no notes': true,
  'no further input': true,
  'no further input needed': true,
  'no further input required': true,
  'no further advice': true,
  'no further advice needed': true,
  lgtm: true,
  'looks good': true,
  'all good': true,
  'agent is on track': true,
  'agent on track': true,
  'on track': true,
  continue: true,
  'carry on': true,
  'continue as planned': true,
}

const DEFAULT_HISTORY_CAPACITY = 4096

export const ADVISOR_MAX_BUDGET_PER_UPDATE = 32

export const ADVISOR_DEFAULT_BUDGET_PER_UPDATE = 4

export const ADVISOR_DEFAULT_IMMUNE_TURNS = 3

export type AdvisorSuppressionReason = 'empty' | 'noise' | 'duplicate' | 'cooldown' | 'rate-limit'

export interface AdvisorAdmission {
  accepted: boolean
  reason?: AdvisorSuppressionReason
}

const SEVERITY_RANK: Record<AdvisorSeverity, number> = { nit: 1, concern: 2, blocker: 3 }

export class AdvisorEmissionGuard {
  readonly #seen = new Map<string, number>()
  readonly #seenOrder: string[] = []
  readonly #slots: { key: string; rank: number }[] = []
  readonly #capacity: number
  readonly #budgetPerUpdate: number
  readonly #immuneTurns: number
  #completedUpdates = 0
  #immuneStart: number | undefined

  constructor(opts: { capacity?: number; budgetPerUpdate?: number; immuneTurns?: number } = {}) {
    this.#capacity =
      typeof opts.capacity === 'number' && Number.isFinite(opts.capacity)
        ? Math.max(1, Math.trunc(opts.capacity))
        : DEFAULT_HISTORY_CAPACITY
    const budget = opts.budgetPerUpdate
    this.#budgetPerUpdate =
      typeof budget === 'number' && Number.isFinite(budget)
        ? Math.min(ADVISOR_MAX_BUDGET_PER_UPDATE, Math.max(1, Math.trunc(budget)))
        : ADVISOR_DEFAULT_BUDGET_PER_UPDATE
    const immune = opts.immuneTurns
    this.#immuneTurns =
      typeof immune === 'number' && Number.isFinite(immune)
        ? Math.max(0, Math.trunc(immune))
        : ADVISOR_DEFAULT_IMMUNE_TURNS
  }

  #immuneActive(): boolean {
    if (this.#immuneStart === undefined || this.#immuneTurns <= 0) return false
    const elapsed = this.#completedUpdates - this.#immuneStart
    return elapsed > 0 && elapsed <= this.#immuneTurns
  }

  reset(): void {
    this.#seen.clear()
    this.#seenOrder.length = 0
    this.#slots.length = 0
    this.#completedUpdates = 0
    this.#immuneStart = undefined
  }

  beginUpdate(): void {
    this.#completedUpdates += 1
    this.#slots.length = 0
  }

  #recordRank(key: string, rank: number): void {
    const isNew = !this.#seen.has(key)
    this.#seen.set(key, rank)
    if (!isNew) return
    this.#seenOrder.push(key)
    if (this.#seenOrder.length > this.#capacity) {
      const stale = this.#seenOrder.shift()
      if (stale !== undefined) this.#seen.delete(stale)
    }
  }

  admit(note: string, severity: AdvisorSeverity): AdvisorAdmission {
    const key = normalizeAdvisorNote(note)
    if (!key) return { accepted: false, reason: 'empty' }
    if (SUPPRESSED_NORMALIZED_PHRASES[key]) return { accepted: false, reason: 'noise' }
    const rank = SEVERITY_RANK[severity]
    const seenRank = this.#seen.get(key) ?? 0
    if (rank <= seenRank) return { accepted: false, reason: 'duplicate' }
    if (severity !== 'blocker' && this.#immuneActive()) {
      return { accepted: false, reason: 'cooldown' }
    }
    const ownSlot = this.#slots.find((s) => s.key === key)
    if (severity === 'blocker') {
      if (ownSlot) this.#slots.splice(this.#slots.indexOf(ownSlot), 1)
      this.#immuneStart = this.#completedUpdates
    } else if (ownSlot) {
      ownSlot.rank = rank
    } else if (this.#slots.length >= this.#budgetPerUpdate) {
      return { accepted: false, reason: 'rate-limit' }
    } else {
      this.#slots.push({ key, rank })
    }
    this.#recordRank(key, rank)
    return { accepted: true }
  }
}
