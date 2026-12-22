import type { Config, MemoryConfig } from '../shared/types/config.js'
import { resolveModelOverride } from './llm-call.js'
import { SHARPSHOOTER_MAX_FILE_LINES } from './types.js'

export interface SharpshooterSettings {
  intervalMinutes: number
  minPromptLength: number
  injectionTokenLimit: number
  maxFileLines: number
  model?: { provider: string; model: string }
}

export interface MemorySettings {
  backend: 'off' | 'sharpshooter'
  sharpshooter: SharpshooterSettings
}

const DEFAULTS: SharpshooterSettings = {
  intervalMinutes: 5,
  minPromptLength: 16,
  injectionTokenLimit: 15000,
  maxFileLines: SHARPSHOOTER_MAX_FILE_LINES,
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback
}

export function resolveMemorySettings(config: Pick<Config, 'memory'>): MemorySettings {
  const memory = config?.memory as Partial<MemoryConfig> | undefined
  const raw = memory?.sharpshooter as Partial<MemorySettings['sharpshooter']> | undefined
  const model = resolveModelOverride(raw?.model)
  return {
    backend: memory?.backend === 'sharpshooter' ? 'sharpshooter' : 'off',
    sharpshooter: {
      intervalMinutes: positiveInt(raw?.intervalMinutes, DEFAULTS.intervalMinutes),
      minPromptLength: positiveInt(raw?.minPromptLength, DEFAULTS.minPromptLength),
      injectionTokenLimit: positiveInt(raw?.injectionTokenLimit, DEFAULTS.injectionTokenLimit),
      maxFileLines: positiveInt(raw?.maxFileLines, DEFAULTS.maxFileLines),
      ...(model ? { model } : {}),
    },
  }
}
