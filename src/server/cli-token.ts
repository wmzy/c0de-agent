import { randomBytes } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { readTokenFile, writeTokenFile } from './token-file.js'

export const CLI_TOKEN_FILE = 'cli-token'

const CLI_TOKEN_PATH_PREFIXES = ['/api/sessions', '/api/chat', '/api/tools']
const CLI_TOKEN_PROJECT_PATH = /^\/api\/projects\/[^/]+\/trust$/

export function cliTokenAllowedPath(path: string): boolean {
  if (path === '/api/projects/from-directory') return true
  if (CLI_TOKEN_PROJECT_PATH.test(path)) return true
  return CLI_TOKEN_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

export function newCliToken(): string {
  return randomBytes(32).toString('hex')
}

export function writeCliToken(dataDir: string, token: string): void {
  try {
    writeTokenFile(join(dataDir, CLI_TOKEN_FILE), token)
  } catch {}
}

export function readCliToken(dataDir: string): string | undefined {
  return readTokenFile(join(dataDir, CLI_TOKEN_FILE))
}

export function removeCliToken(dataDir: string, token: string): void {
  try {
    if (readCliToken(dataDir) === token) unlinkSync(join(dataDir, CLI_TOKEN_FILE))
  } catch {}
}
