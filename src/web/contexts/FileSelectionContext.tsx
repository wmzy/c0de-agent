import { createContext, useContext } from 'react'

export type LineRange = { start: number; end: number }

export type FileTarget = { path: string; range?: LineRange } | null

export type FileChangeGuard = (next: FileTarget) => boolean

export type DirtyProbe = () => boolean

export type FileSelection = {
  selectedFile: string | null
  openFile: (path: string, range?: LineRange) => void
  closeFile: () => void
  revealRange?: LineRange | null
  registerGuard?: (fn: FileChangeGuard | null) => void
  registerDirtyProbe?: (fn: DirtyProbe | null) => void
  hasUnsavedEdits?: () => boolean
}

export const FileSelectionContext = createContext<FileSelection | null>(null)

export function useFileSelection(): FileSelection {
  const ctx = useContext(FileSelectionContext)
  if (!ctx) throw new Error('useFileSelection must be used within FileSelectionContext')
  return ctx
}
