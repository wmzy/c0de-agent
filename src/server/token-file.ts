import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function readTokenFile(path: string): string | undefined {
  try {
    const token = readFileSync(path, 'utf8').trim()
    return token.length > 0 ? token : undefined
  } catch {
    return undefined
  }
}

export function writeTokenFile(path: string, token: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, token, { mode: 0o600 })
}
