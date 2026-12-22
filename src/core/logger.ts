import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

type Logger = {
  debug: (message: string) => void
  info: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

function resolveDataDir(): string {
  const envDir = process.env.C0DE_DB_DIR
  if (envDir && envDir.trim() !== '') return isAbsolute(envDir) ? envDir : resolve(envDir)
  const xdg = process.env.XDG_DATA_HOME
  if (xdg && xdg.trim() !== '') return join(xdg, 'c0de')
  return join(homedir(), '.local', 'share', 'c0de')
}

function resolveLogDir(): string {
  return join(resolveDataDir(), 'logs')
}

function resolveThreshold(): LogLevel {
  const raw = process.env.C0DE_LOG_LEVEL?.trim().toLowerCase()
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') return raw
  return 'info'
}

function localDay(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

type LogFile = { dir: string; day: string; path: string }

let threshold: LogLevel | undefined
let file: LogFile | undefined
let fileFailed = false

function initFile(): LogFile | undefined {
  const dir = resolveLogDir()
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    fileFailed = true
    return undefined
  }
  const day = localDay(new Date())
  return { dir, day, path: join(dir, `c0de.${day}.log`) }
}

function writeLog(level: LogLevel, namespace: string, message: string): void {
  if (threshold === undefined) threshold = resolveThreshold()
  if (LEVEL_ORDER[level] < LEVEL_ORDER[threshold]) return
  if (!fileFailed && file === undefined) file = initFile()
  const target = file
  if (target !== undefined) {
    try {
      const now = new Date()
      const day = localDay(now)
      if (day !== target.day) {
        target.day = day
        target.path = join(target.dir, `c0de.${day}.log`)
        mkdirSync(target.dir, { recursive: true })
      }
      appendFileSync(
        target.path,
        `${JSON.stringify({ ts: now.toISOString(), level, ns: namespace, msg: message })}\n`,
      )
    } catch {}
  }
  if (level === 'warn') console.warn(message)
  else if (level === 'error') console.error(message)
}

function getLogger(namespace: string): Logger {
  return {
    debug: (message: string) => writeLog('debug', namespace, message),
    info: (message: string) => writeLog('info', namespace, message),
    warn: (message: string) => writeLog('warn', namespace, message),
    error: (message: string) => writeLog('error', namespace, message),
  }
}

export type { Logger, LogLevel }
export { getLogger, resolveDataDir, resolveLogDir }
