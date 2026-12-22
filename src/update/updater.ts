import { type ChildProcess, spawn } from 'node:child_process'
import { realpathSync, statSync, watch } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { clampTimerDelay } from '../shared/timer.js'
import { errorMessage } from '../shared/utils/string.js'
import type { SessionSnapshot } from './snapshot.js'
import { DEFAULT_PACKAGE } from './version.js'

type HotUpdateResult =
  | { _tag: 'success'; snapshotPath: string; installMethod: string }
  | { _tag: 'install_failed'; error: string; snapshotPath: string }
  | { _tag: 'spawn_failed'; error: string; snapshotPath: string }
  | { _tag: 'manual_install_required'; error: string; snapshotPath: string; command: string }

type InstallOnlyResult =
  | { _tag: 'success'; installMethod: string }
  | { _tag: 'install_failed'; error: string }
  | { _tag: 'manual_install_required'; error: string; command: string }

type SpawnFn = (snapshotPath: string, argv: string[], opts?: HotUpdateOptions) => Promise<void>

type HotUpdateOptions = {
  installFn?: (pkg: string, method: InstallMethod) => Promise<void>
  spawnNewInstanceFn?: SpawnFn
  packageName?: string
  snapshotPath?: string
  restoreFlag?: string
  handoffPort?: number
  port?: number
  host?: string
  authToken?: string
  manualWaitTimeoutMs?: number
}

type InstallMethod = { kind: 'npm' } | { kind: 'pnpm' } | { kind: 'unknown'; hint: string }

const DEFAULT_MANUAL_WAIT_TIMEOUT_MS = 10 * 60 * 1000

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000

const ownedSnapshotDirs = new Set<string>()

function detectInstallMethod(): InstallMethod {
  const entry = process.argv[1]
  if (!entry) return { kind: 'unknown', hint: '无法确定入口脚本' }
  let real = entry
  try {
    real = realpathSync(entry)
  } catch {}
  const p = real.replace(/\\/g, '/')
  if (p.includes('/.pnpm/')) return { kind: 'pnpm' }
  if (p.includes('/node_modules/')) return { kind: 'npm' }
  if (p.includes('/_npx/')) {
    return { kind: 'unknown', hint: '通过 npx 临时缓存运行，无法自动更新' }
  }
  return { kind: 'unknown', hint: `无法识别安装方式（入口：${basename(entry)}）` }
}

function defaultInstall(pkg: string, method: InstallMethod): Promise<void> {
  return new Promise((resolve, reject) => {
    const cmd = method.kind === 'pnpm' ? 'pnpm' : 'npm'
    const args = method.kind === 'pnpm' ? ['add', '-g', pkg] : ['install', '-g', pkg]
    const child = spawn(cmd, args, { stdio: 'ignore' })
    const timer = setTimeout(() => {
      child.kill()
      reject(
        new Error(
          `${cmd} ${args.join(' ')} 超过 ${INSTALL_TIMEOUT_MS / 60000} 分钟未完成，已终止（网络停滞？）`,
        ),
      )
    }, INSTALL_TIMEOUT_MS)
    const settle = () => clearTimeout(timer)
    child.on('error', (err) => {
      settle()
      reject(err)
    })
    child.on('exit', (code, signal) => {
      settle()
      if (code === 0) resolve()
      else
        reject(
          new Error(
            `${cmd} ${args.join(' ')} ${signal !== null ? `killed by signal ${signal}` : `exited with ${code}`}`,
          ),
        )
    })
  })
}

function manualInstallCommand(pkg: string): string {
  return `npm install -g ${pkg}   # 或 pnpm add -g ${pkg}`
}

type FileStatFingerprint = { size: number; mtimeMs: number }

function statFingerprint(path: string): FileStatFingerprint | null {
  try {
    const s = statSync(path)
    return { size: s.size, mtimeMs: s.mtimeMs }
  } catch {
    return null
  }
}

function captureProgramBaseline(): Map<string, FileStatFingerprint | null> | null {
  const entry = process.argv[1]
  if (!entry) return null
  const paths = new Set<string>([entry])
  try {
    paths.add(realpathSync(entry))
  } catch {}
  const baseline = new Map<string, FileStatFingerprint | null>()
  for (const p of paths) baseline.set(p, statFingerprint(p))
  return baseline
}

function waitForProgramChange(
  timeoutMs: number,
  baseline: Map<string, FileStatFingerprint | null>,
  signal?: AbortSignal,
  pollMs = 1000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const entry = process.argv[1]
    if (!entry) {
      reject(new Error('无法确定程序入口文件'))
      return
    }
    const paths = new Set<string>([entry])
    try {
      paths.add(realpathSync(entry))
    } catch {}

    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let interval: ReturnType<typeof setInterval> | null = null
    const watchers: ReturnType<typeof watch>[] = []

    const onAbort = (): void => finish(() => reject(new Error('waiting aborted')))

    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      if (timer) clearTimeout(timer)
      if (interval) clearInterval(interval)
      for (const w of watchers) w.close()
      fn()
    }

    const changed = (): boolean => {
      for (const [p, before] of baseline) {
        const after = statFingerprint(p)
        if (before === null) {
          if (after !== null) return true
          continue
        }
        if (after === null || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
          return true
        }
      }
      return false
    }

    signal?.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => finish(() => reject(new Error('等待程序文件变更超时'))), timeoutMs)
    interval = setInterval(() => {
      if (changed()) finish(() => resolve())
    }, pollMs)

    for (const p of paths) {
      try {
        const dir = dirname(p)
        watchers.push(
          watch(dir, () => {
            if (changed()) finish(() => resolve())
          }),
        )
      } catch {}
    }
  })
}

function defaultSpawn(
  _snapshotPath: string,
  argv: string[],
  opts?: HotUpdateOptions,
): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child: ChildProcess = spawn(process.argv0, [process.argv[1] ?? '', ...argv], {
        detached: true,
        stdio: 'ignore',
        ...(opts?.authToken ? { env: { ...process.env, C0DE_AUTH_TOKEN: opts.authToken } } : {}),
      })
      child.unref()
      resolve()
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function buildSpawnArgv(snapshotPath: string, opts: HotUpdateOptions): string[] {
  const restoreFlag = opts.restoreFlag ?? '--restore'
  const argv = [
    'serve',
    restoreFlag,
    snapshotPath,
    ...(opts.port !== undefined ? ['--port', String(opts.port)] : []),
    ...(opts.host ? ['--host', opts.host] : []),
  ]
  if (opts.handoffPort !== undefined) {
    argv.push('--handoff-port', String(opts.handoffPort))
  }
  return argv
}

async function writeSnapshot(snapshot: SessionSnapshot, opts: HotUpdateOptions): Promise<string> {
  if (opts.snapshotPath) {
    await writeFile(opts.snapshotPath, JSON.stringify(snapshot), 'utf8')
    return opts.snapshotPath
  }
  const dir = await mkdtemp(join(tmpdir(), 'c0de-update-'))
  ownedSnapshotDirs.add(dir)
  const snapshotPath = join(dir, 'snapshot.json')
  await writeFile(snapshotPath, JSON.stringify(snapshot), 'utf8')
  return snapshotPath
}

async function spawnAfterInstall(
  snapshotPath: string,
  method: InstallMethod,
  opts: HotUpdateOptions,
): Promise<HotUpdateResult> {
  const spawnNew = opts.spawnNewInstanceFn ?? defaultSpawn
  const argv = buildSpawnArgv(snapshotPath, opts)
  try {
    await spawnNew(snapshotPath, argv, opts)
  } catch (error) {
    return {
      _tag: 'spawn_failed',
      error: errorMessage(error),
      snapshotPath,
    }
  }
  return { _tag: 'success', snapshotPath, installMethod: method.kind }
}

async function performHandoff(
  snapshot: SessionSnapshot,
  method: InstallMethod,
  opts: HotUpdateOptions = {},
): Promise<HotUpdateResult> {
  const snapshotPath = await writeSnapshot(snapshot, opts)
  return spawnAfterInstall(snapshotPath, method, opts)
}

async function attemptInstall(
  pkg: string,
  opts: HotUpdateOptions,
): Promise<{ method: InstallMethod; error: string | null }> {
  const method = detectInstallMethod()
  if (method.kind === 'unknown') return { method, error: method.hint }
  try {
    await (opts.installFn ?? defaultInstall)(pkg, method)
  } catch (error) {
    return { method, error: errorMessage(error) }
  }
  return { method, error: null }
}

async function performHotUpdate(
  snapshot: SessionSnapshot,
  opts: HotUpdateOptions = {},
): Promise<HotUpdateResult> {
  const pkg = opts.packageName ?? DEFAULT_PACKAGE
  const snapshotPath = await writeSnapshot(snapshot, opts)

  const baseline = captureProgramBaseline()

  const { method, error: installError } = await attemptInstall(pkg, opts)
  if (method.kind === 'unknown') {
    const command = manualInstallCommand(pkg)
    if (!baseline) {
      return {
        _tag: 'manual_install_required',
        error: '无法确定程序入口文件，无法监听更新',
        snapshotPath,
        command,
      }
    }
    try {
      await waitForProgramChange(
        clampTimerDelay(opts.manualWaitTimeoutMs, DEFAULT_MANUAL_WAIT_TIMEOUT_MS, 1),
        baseline,
      )
    } catch (error) {
      return { _tag: 'manual_install_required', error: errorMessage(error), snapshotPath, command }
    }
  } else if (installError !== null) {
    return { _tag: 'install_failed', error: installError, snapshotPath }
  }

  return spawnAfterInstall(snapshotPath, method, opts)
}

async function performInstall(opts: HotUpdateOptions = {}): Promise<InstallOnlyResult> {
  const pkg = opts.packageName ?? DEFAULT_PACKAGE
  const { method, error } = await attemptInstall(pkg, opts)
  if (method.kind === 'unknown') {
    return {
      _tag: 'manual_install_required',
      error: method.hint,
      command: manualInstallCommand(pkg),
    }
  }
  if (error !== null) return { _tag: 'install_failed', error }
  return { _tag: 'success', installMethod: method.kind }
}

async function cleanupSnapshot(snapshotPath: string): Promise<void> {
  const dir = dirname(snapshotPath)
  if (ownedSnapshotDirs.has(dir)) {
    ownedSnapshotDirs.delete(dir)
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return
  }
  await rm(snapshotPath, { force: true }).catch(() => {})
}

export type { HotUpdateOptions, HotUpdateResult, InstallMethod, InstallOnlyResult, SpawnFn }
export {
  cleanupSnapshot,
  detectInstallMethod,
  manualInstallCommand,
  performHandoff,
  performHotUpdate,
  performInstall,
  waitForProgramChange,
}
