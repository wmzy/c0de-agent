import { createContext, useContext } from 'react'
import type { ShakeRegionView } from '@/types/index.js'

export type ShakeModeValue = {
  enabled: boolean
  regionsByMessage: Map<string, ShakeRegionView[]>
  selected: Set<string>
  onToggle: (id: string) => void
}

const ShakeContext = createContext<ShakeModeValue | null>(null)

export const ShakeProvider = ShakeContext.Provider

export function useShakeMode(): ShakeModeValue | null {
  return useContext(ShakeContext)
}
