import { accessSync, constants, existsSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import type { LspServerUserConfig } from '../shared/types/config.js'
import type { LspServerDef } from './types.js'
import { extensionOf } from './types.js'

const BUILTIN_LSP_SERVERS: Record<string, Omit<LspServerDef, 'name'>> = {
  'typescript-language-server': {
    command: 'typescript-language-server',
    args: ['--stdio'],
    fileTypes: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'],
    rootMarkers: ['package.json', 'tsconfig.json'],
  },
  pyright: {
    command: 'pyright-langserver',
    args: ['--stdio'],
    fileTypes: ['py'],
    rootMarkers: ['pyproject.toml', 'requirements.txt', 'setup.py', '.git'],
  },
  gopls: {
    command: 'gopls',
    args: [],
    fileTypes: ['go'],
    rootMarkers: ['go.mod', '.git'],
  },
  clangd: {
    command: 'clangd',
    args: [],
    fileTypes: ['c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh'],
    rootMarkers: ['compile_commands.json', '.clangd', 'CMakeLists.txt', '.git'],
  },
  'rust-analyzer': {
    command: 'rust-analyzer',
    args: [],
    fileTypes: ['rs'],
    rootMarkers: ['Cargo.toml', '.git'],
  },
}

function resolveServers(config: {
  lsp: { servers: Record<string, LspServerUserConfig> }
}): LspServerDef[] {
  const user = config.lsp?.servers ?? {}
  const out: LspServerDef[] = []
  for (const [name, builtin] of Object.entries(BUILTIN_LSP_SERVERS)) {
    const override = user[name]
    if (override?.disabled) continue
    const merged: LspServerDef = {
      name,
      command: override?.command ?? builtin.command,
      args: override?.args ?? builtin.args,
      fileTypes: override?.fileTypes ?? builtin.fileTypes,
      rootMarkers: override?.rootMarkers ?? builtin.rootMarkers,
      ...(override?.initOptions ? { initOptions: override.initOptions } : {}),
      ...(override?.settings ? { settings: override.settings } : {}),
    }
    out.push(merged)
  }
  for (const name of Object.keys(user).sort()) {
    if (name in BUILTIN_LSP_SERVERS) continue
    const custom = user[name]
    if (!custom || custom.disabled || !custom.command) continue
    out.push({
      name,
      command: custom.command,
      args: custom.args ?? [],
      fileTypes: custom.fileTypes ?? [],
      rootMarkers: custom.rootMarkers ?? ['.git'],
      ...(custom.initOptions ? { initOptions: custom.initOptions } : {}),
      ...(custom.settings ? { settings: custom.settings } : {}),
    })
  }
  return out
}

function pickServersForFile(servers: LspServerDef[], absPath: string): LspServerDef[] {
  const ext = extensionOf(absPath)
  if (!ext) return []
  return servers.filter((s) => s.fileTypes.includes(ext))
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function resolveBinary(command: string, rootDir: string): string | null {
  if (command.includes('/') || isAbsolute(command)) {
    const p = resolve(command)
    return isExecutable(p) ? p : null
  }
  const local = join(rootDir, 'node_modules', '.bin', command)
  if (isExecutable(local)) return local
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, command)
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function findWorkspaceRoot(fromDir: string, markers: string[]): string {
  let dir = resolve(fromDir)
  for (;;) {
    if (markers.some((m) => existsSync(join(dir, m)))) return dir
    const parent = dirname(dir)
    if (parent === dir) return resolve(fromDir)
    dir = parent
  }
}

export { BUILTIN_LSP_SERVERS, findWorkspaceRoot, pickServersForFile, resolveBinary, resolveServers }
