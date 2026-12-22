import { resolveRoleModel } from '../core/model-roles.js'
import { resolveModelOverride } from '../memory/llm-call.js'
import type { AdvisorConfig, Config } from '../shared/types/config.js'
import {
  ADVISOR_DEFAULT_BUDGET_PER_UPDATE,
  ADVISOR_DEFAULT_IMMUNE_TURNS,
  ADVISOR_MAX_BUDGET_PER_UPDATE,
} from './emission-guard.js'

export interface AdvisorSettings {
  enabled: boolean
  model: { provider: string; model: string }
  maxNotesPerUpdate: number
  immuneTurns: number
  continueSeverity: 'off' | 'blocker' | 'concern'
}

function intIn(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

export function resolveAdvisorSettings(
  config: Pick<Config, 'advisor' | 'defaultProvider' | 'defaultModel' | 'roleRouting'>,
): AdvisorSettings {
  const raw = config?.advisor as Partial<AdvisorConfig> | undefined
  return {
    enabled: raw?.enabled === true,
    model: resolveModelOverride(raw?.model) ?? resolveRoleModel(config, 'slow'),
    maxNotesPerUpdate: intIn(
      raw?.maxNotesPerUpdate,
      1,
      ADVISOR_MAX_BUDGET_PER_UPDATE,
      ADVISOR_DEFAULT_BUDGET_PER_UPDATE,
    ),
    immuneTurns: intIn(raw?.immuneTurns, 0, Number.MAX_SAFE_INTEGER, ADVISOR_DEFAULT_IMMUNE_TURNS),
    continueSeverity:
      raw?.continueSeverity === 'off' || raw?.continueSeverity === 'concern'
        ? raw.continueSeverity
        : 'blocker',
  }
}
