import { fileURLToPath, pathToFileURL } from 'node:url'

type LspPosition = { line: number; character: number }
type LspRange = { start: LspPosition; end: LspPosition }
type LspLocation = { uri: string; range: LspRange }
type LspLocationLink = {
  originSelectionRange?: LspRange
  targetUri: string
  targetRange: LspRange
  targetSelectionRange?: LspRange
}
type LspDiagnosticSeverity = 1 | 2 | 3 | 4
type LspDiagnostic = {
  range: LspRange
  severity?: LspDiagnosticSeverity
  code?: number | string
  source?: string
  message: string
}
type LspDocumentSymbol = {
  name: string
  detail?: string
  kind: number
  range: LspRange
  selectionRange: LspRange
  children?: LspDocumentSymbol[]
}
type LspSymbolInformation = {
  name: string
  kind: number
  location: LspLocation
  containerName?: string
}
type LspTextEdit = { range: LspRange; newText: string }
type LspTextDocumentEdit = {
  textDocument: { uri: string; version?: number | null }
  edits: LspTextEdit[]
}
type LspResourceOperation = { kind: 'create' | 'rename' | 'delete' } & Record<string, unknown>
type LspDocumentChange = LspTextDocumentEdit | LspResourceOperation
type LspWorkspaceEdit = {
  changes?: Record<string, LspTextEdit[]>
  documentChanges?: LspDocumentChange[]
}

type LspServerDef = {
  name: string
  command: string
  args: string[]
  fileTypes: string[]
  rootMarkers: string[]
  initOptions?: Record<string, unknown>
  settings?: Record<string, unknown>
}

type LspReconcileResult = { uri: string; version: number }

type LspFreshness = { diagnostics: LspDiagnostic[]; stale: boolean }

type LspClient = {
  serverName: string
  workspaceRoot: string
  initialize: () => Promise<{ capabilities?: Record<string, unknown> }>
  request: (method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>
  notify: (method: string, params?: unknown) => void
  didOpen: (absPath: string, text: string) => number
  didChange: (absPath: string, text: string) => number
  reconcileFromDisk: (absPath: string) => Promise<LspReconcileResult>
  waitForDiagnostics: (
    uri: string,
    afterVersion: number,
    timeoutMs: number,
  ) => Promise<LspFreshness>
  diagnosticsFor: (uri: string) => LspDiagnostic[]
  isDead: () => boolean
  dispose: () => Promise<void>
}

const EXTENSION_LANGUAGE_IDS: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascriptreact',
  py: 'python',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
}

function languageIdForExtension(ext: string): string {
  return EXTENSION_LANGUAGE_IDS[ext.toLowerCase()] ?? 'plaintext'
}

function extensionOf(absPath: string): string {
  const base = absPath.replaceAll('\\', '/').split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase()
}

function pathToFileUri(absPath: string): string {
  return pathToFileURL(absPath).href
}

function uriToPath(uri: string): string {
  if (!uri.startsWith('file://')) return uri
  try {
    return fileURLToPath(uri)
  } catch {
    return decodeURIComponent(uri.replace(/^file:\/\//, ''))
  }
}

export type {
  LspClient,
  LspDiagnostic,
  LspDiagnosticSeverity,
  LspDocumentChange,
  LspDocumentSymbol,
  LspFreshness,
  LspLocation,
  LspLocationLink,
  LspPosition,
  LspRange,
  LspReconcileResult,
  LspResourceOperation,
  LspServerDef,
  LspSymbolInformation,
  LspTextDocumentEdit,
  LspTextEdit,
  LspWorkspaceEdit,
}
export { EXTENSION_LANGUAGE_IDS, extensionOf, languageIdForExtension, pathToFileUri, uriToPath }
