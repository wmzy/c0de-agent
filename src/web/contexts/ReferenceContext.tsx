import type { ReactNode } from 'react'
import { createContext, useContext, useState } from 'react'

export type FileReferenceAPI = {
  insertFileReference: (path: string) => void
  insertSnippetReference: (
    path: string,
    lineStart: number,
    lineEnd: number,
    snippet: string,
  ) => void
  insertTerminalReference: (label: string, content: string) => void
  insertPromptText?: (text: string) => void
}

type FileReferenceContextValue = {
  api: FileReferenceAPI | null
  setApi: (api: FileReferenceAPI | null) => void
}

const ReferenceContext = createContext<FileReferenceContextValue | null>(null)

export function FileReferenceProvider({ children }: { children: ReactNode }) {
  const [api, setApi] = useState<FileReferenceAPI | null>(null)
  return <ReferenceContext.Provider value={{ api, setApi }}>{children}</ReferenceContext.Provider>
}

export { ReferenceContext }

export function useFileReference(): FileReferenceAPI | null {
  return useContext(ReferenceContext)?.api ?? null
}

export function useFileReferenceSetter(): (api: FileReferenceAPI | null) => void {
  return useContext(ReferenceContext)?.setApi ?? (() => {})
}
