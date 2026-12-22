import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { readJsonFileSafe } from '../shared/utils/json-file.js'
import type { SharpshooterDelta, SharpshooterState } from './types.js'

export function sharpshooterRoot(memoriesRoot: string): string {
  return join(memoriesRoot, 'sharpshooter')
}

function sanitizeBankName(value: string | undefined): string | undefined {
  const raw = value?.trim()
  if (!raw) return undefined
  const sanitized = raw.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return sanitized || undefined
}

function limitBankName(name: string): string {
  if (name.length <= 64) return name
  const hash = createHash('sha256').update(name).digest('base64url').slice(0, 10)
  const prefix = name.slice(0, 52).replace(/-+$/g, '') || 'bank'
  return `${prefix}-${hash}`
}

export function projectBankSegment(cwd: string): string {
  const resolved = resolve(cwd || '.')
  const base = sanitizeBankName(basename(resolved)) ?? 'default'
  const hash = createHash('sha256').update(resolved).digest('base64url').slice(0, 10)
  return limitBankName(`${base}-${hash}`)
}

export function bankDir(memoriesRoot: string, cwd: string): string {
  return join(sharpshooterRoot(memoriesRoot), projectBankSegment(cwd))
}

export async function clearBank(memoriesRoot: string, cwd: string): Promise<void> {
  await fs.rm(bankDir(memoriesRoot, cwd), { recursive: true, force: true })
}

export function memoryFilePath(memoriesRoot: string, cwd: string, file: string): string {
  return join(bankDir(memoriesRoot, cwd), file)
}

export function queueDir(memoriesRoot: string, cwd: string): string {
  return join(bankDir(memoriesRoot, cwd), 'queue')
}

export function sanitizeSessionId(sessionId: string): string {
  const cleaned = sessionId.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'session'
}

function queueFileName(ts: number): string {
  const nonce = Math.random().toString(36).slice(2, 6).padEnd(4, '0')
  return `${ts.toString(36).padStart(10, '0')}-${nonce}.json`
}

export async function appendDelta(
  memoriesRoot: string,
  cwd: string,
  delta: SharpshooterDelta,
): Promise<void> {
  const dir = join(queueDir(memoriesRoot, cwd), sanitizeSessionId(delta.sessionId))
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(join(dir, queueFileName(delta.ts)), JSON.stringify(delta), 'utf-8')
}

export interface QueuedDelta {
  delta: SharpshooterDelta
  file: string
}

export interface SharpshooterSessionDeltas {
  sessionId: string
  deltas: QueuedDelta[]
}

const SESSION_DIR_RE = /^[A-Za-z0-9_-]+$/

function isDeltaShape(parsed: unknown): parsed is SharpshooterDelta {
  if (!parsed || typeof parsed !== 'object') return false
  const d = parsed as Record<string, unknown>
  return d.v === 1 && typeof d.statement === 'string'
}

export async function listDeltas(
  memoriesRoot: string,
  cwd: string,
): Promise<SharpshooterSessionDeltas[]> {
  const root = queueDir(memoriesRoot, cwd)
  let sessionDirs: string[]
  try {
    sessionDirs = (await fs.readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && SESSION_DIR_RE.test(entry.name))
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const groups: SharpshooterSessionDeltas[] = []
  for (const sessionId of sessionDirs) {
    const dir = join(root, sessionId)
    const names = (await fs.readdir(dir).catch(() => [] as string[]))
      .filter((name) => name.endsWith('.json'))
      .sort((a, b) => a.localeCompare(b))
    const deltas: QueuedDelta[] = []
    for (const name of names) {
      const file = join(dir, name)
      const parsed = readJsonFileSafe<SharpshooterDelta>(file)
      if (parsed !== null && isDeltaShape(parsed)) deltas.push({ delta: parsed, file })
    }
    if (deltas.length > 0) groups.push({ sessionId, deltas })
  }
  groups.sort((a, b) => (a.deltas[0]?.delta.ts ?? 0) - (b.deltas[0]?.delta.ts ?? 0))
  return groups
}

export async function consumeDeltas(files: readonly string[]): Promise<void> {
  const dirs = new Set<string>()
  for (const file of files) {
    try {
      await fs.rm(file, { force: true })
    } catch {}
    dirs.add(dirname(file))
  }
  for (const dir of dirs) {
    const remaining = await fs.readdir(dir).catch(() => null)
    if (remaining !== null && remaining.length === 0) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export async function queueDepth(memoriesRoot: string, cwd: string): Promise<number> {
  const groups = await listDeltas(memoriesRoot, cwd)
  return groups.reduce((sum, group) => sum + group.deltas.length, 0)
}

export function readState(memoriesRoot: string, cwd: string): SharpshooterState {
  const parsed = readJsonFileSafe<SharpshooterState>(join(bankDir(memoriesRoot, cwd), 'state.json'))
  if (parsed && typeof parsed === 'object' && parsed.v === 1) return parsed
  return { v: 1, lastConsolidatedAt: 0 }
}

export async function writeState(
  memoriesRoot: string,
  cwd: string,
  state: SharpshooterState,
): Promise<void> {
  const file = join(bankDir(memoriesRoot, cwd), 'state.json')
  await fs.mkdir(dirname(file), { recursive: true })
  await fs.writeFile(file, `${JSON.stringify(state, null, '\t')}\n`, 'utf-8')
}

const LOCK_STALE_MS = 10 * 60_000

export interface BankLock {
  release: () => Promise<void>
}

function lockPath(memoriesRoot: string, cwd: string, name: string): string {
  return join(bankDir(memoriesRoot, cwd), `${name}.lock`)
}

async function tryCreateLockFile(path: string, token: string): Promise<boolean> {
  try {
    const handle = await fs.open(path, 'wx')
    try {
      await handle.writeFile(token, 'utf-8')
    } finally {
      await handle.close()
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

export async function acquireBankLock(
  memoriesRoot: string,
  cwd: string,
  name: string,
): Promise<BankLock | null> {
  const path = lockPath(memoriesRoot, cwd, name)
  await fs.mkdir(dirname(path), { recursive: true })
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  if (await tryCreateLockFile(path, token)) return releaseFor(path, token)
  try {
    const stat = await fs.stat(path)
    if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
      await fs.rm(path, { force: true })
      if (await tryCreateLockFile(path, token)) return releaseFor(path, token)
    }
  } catch {}
  return null
}

function releaseFor(path: string, token: string): BankLock {
  let released = false
  return {
    async release(): Promise<void> {
      if (released) return
      released = true
      try {
        const current = await fs.readFile(path, 'utf-8').catch(() => null)
        if (current === token) await fs.rm(path, { force: true })
      } catch {}
    },
  }
}
