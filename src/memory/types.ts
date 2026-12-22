export type SharpshooterDeltaKind =
  | 'architecture_decision'
  | 'product_decision'
  | 'style_decision'
  | 'constraint'
  | 'rejected_approach'
  | 'correction'

export type SharpshooterDeltaSource = 'explicit_user' | 'contextual_resolution'

export interface SharpshooterFriction {
  corrective: boolean
  regression: boolean
  subtle: boolean
}

export interface SharpshooterDelta {
  v: 1
  kind: SharpshooterDeltaKind
  statement: string
  rejectedAlternative?: string
  rationale?: string
  source: SharpshooterDeltaSource
  evidence: string
  friction: SharpshooterFriction
  sessionId: string
  ts: number
}

export const SHARPSHOOTER_MEMORY_FILES = ['architecture.md', 'product.md', 'style.md'] as const

export type SharpshooterMemoryFile = (typeof SHARPSHOOTER_MEMORY_FILES)[number]

export const SHARPSHOOTER_MAX_FILE_LINES = 120

export interface SharpshooterState {
  v: 1
  lastConsolidatedAt: number
  lastResult?: {
    at: number
    sessions: number
    deltas: number
    model: string
  }
  lastError?: {
    at: number
    message: string
    failures?: number
  }
}
