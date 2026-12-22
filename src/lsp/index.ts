export type { LspProcess, LspSpawn } from './client.js'
export { createLspClient, normalizeLocations } from './client.js'
export type { LspManager, LspManagerOptions } from './manager.js'
export { createLspManager, defaultLspManager } from './manager.js'
export {
  BUILTIN_LSP_SERVERS,
  findWorkspaceRoot,
  pickServersForFile,
  resolveBinary,
  resolveServers,
} from './servers.js'
export type {
  LspClient,
  LspDiagnostic,
  LspDocumentSymbol,
  LspLocation,
  LspLocationLink,
  LspPosition,
  LspRange,
  LspServerDef,
  LspSymbolInformation,
  LspTextEdit,
  LspWorkspaceEdit,
} from './types.js'
export { extensionOf, languageIdForExtension, pathToFileUri, uriToPath } from './types.js'
