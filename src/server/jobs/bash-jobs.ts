import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  BashJobInfo,
  BashJobReadResult,
  BashJobStartOptions,
  BashJobs,
} from '../../shared/types/jobs.js'
import { createHeadTailBuffer, type HeadTailBuffer } from '../../shared/utils/output-buffer.js'

type JobEntry = {
  info: BashJobInfo
  child: ChildProcess
  buffer: HeadTailBuffer
  logPath: string
  logStream?: WriteStream
  waiters: Set<() => void>
}

type CreateBashJobsOptions = {
  logDir?: string
}

function resolveJobsDir(): string {
  const envDir = process.env.C0DE_DB_DIR
  if (envDir && envDir.trim() !== '') return join(envDir, 'jobs')
  const xdg = process.env.XDG_DATA_HOME
  const dataRoot =
    xdg && xdg.trim() !== '' ? join(xdg, 'c0de') : join(homedir(), '.local', 'share', 'c0de')
  return join(dataRoot, 'pglite', 'jobs')
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals): boolean {
  if (!pid) return false
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

function createBashJobs(opts: CreateBashJobsOptions = {}): BashJobs {
  const logDir = opts.logDir ?? resolveJobsDir()
  const jobs = new Map<string, JobEntry>()

  const snapshotInfo = (info: BashJobInfo): BashJobInfo => ({ ...info })

  const settleWaiters = (entry: JobEntry): void => {
    for (const notify of [...entry.waiters]) notify()
    entry.waiters.clear()
  }

  const markExited = (
    entry: JobEntry,
    code: number | null,
    signal: NodeJS.Signals | null,
    error?: string,
  ): void => {
    if (entry.info.status === 'exited') return
    entry.info = {
      ...entry.info,
      status: 'exited',
      exitCode: code,
      signal: signal ?? null,
      endedAt: Date.now(),
      ...(error ? { error } : {}),
    }
    try {
      entry.logStream?.end()
    } catch {}
    settleWaiters(entry)
  }

  const start = (startOpts: BashJobStartOptions): BashJobInfo => {
    mkdirSync(logDir, { recursive: true })
    const jobId = randomUUID()
    const logPath = join(logDir, `${jobId}.log`)
    const buffer = createHeadTailBuffer()
    let logStream: WriteStream | undefined
    try {
      logStream = createWriteStream(logPath, { flags: 'a' })
      logStream.on('error', () => {})
    } catch {}
    const child = spawn(startOpts.command, {
      cwd: startOpts.cwd,
      shell: true,
      env: { ...process.env, ...startOpts.env },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const info: BashJobInfo = {
      jobId,
      sessionId: startOpts.sessionId,
      command: startOpts.command,
      cwd: startOpts.cwd,
      status: 'running',
      exitCode: null,
      startedAt: Date.now(),
    }
    const entry: JobEntry = { info, child, buffer, logPath, waiters: new Set() }
    if (logStream) entry.logStream = logStream
    jobs.set(jobId, entry)

    const append = (chunk: Buffer | string): void => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      buffer.append(buf)
      try {
        logStream?.write(buf)
      } catch {}
    }
    child.stdout?.on('data', (data: Buffer | string) => append(data))
    child.stderr?.on('data', (data: Buffer | string) => append(data))
    child.on('close', (code, signal) => {
      markExited(entry, code, signal)
    })
    child.on('error', (err: Error) => {
      append(`\n[spawn error] ${err.message}\n`)
      markExited(entry, null, null, err.message)
    })
    return snapshotInfo(info)
  }

  const wait = (
    jobId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BashJobInfo | undefined> => {
    const entry = jobs.get(jobId)
    if (!entry) return Promise.resolve(undefined)
    if (entry.info.status === 'exited') return Promise.resolve(snapshotInfo(entry.info))
    return new Promise<BashJobInfo | undefined>((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      const finish = (): void => {
        if (done) return
        done = true
        if (timer !== undefined) clearTimeout(timer)
        if (signal && onAbort) signal.removeEventListener('abort', onAbort)
        entry.waiters.delete(finish)
        resolve(snapshotInfo(entry.info))
      }
      entry.waiters.add(finish)
      if (timeoutMs > 0) timer = setTimeout(finish, timeoutMs)
      if (signal) {
        onAbort = finish
        if (signal.aborted) {
          finish()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  return {
    start,
    list(sessionId) {
      const out: BashJobInfo[] = []
      for (const entry of jobs.values()) {
        if (sessionId !== undefined && entry.info.sessionId !== sessionId) continue
        out.push(snapshotInfo(entry.info))
      }
      return out.sort((a, b) => a.startedAt - b.startedAt)
    },
    get(jobId) {
      const entry = jobs.get(jobId)
      return entry ? snapshotInfo(entry.info) : undefined
    },
    read(jobId): BashJobReadResult | undefined {
      const entry = jobs.get(jobId)
      if (!entry) return undefined
      const snap = entry.buffer.snapshot()
      return {
        job: snapshotInfo(entry.info),
        output: snap.text,
        truncated: snap.truncated,
        totalBytes: snap.totalBytes,
        omittedBytes: snap.omittedBytes,
        logPath: entry.logPath,
      }
    },
    wait,
    kill(jobId) {
      const entry = jobs.get(jobId)
      if (!entry || entry.info.status === 'exited') return false
      const pid = entry.child.pid
      if (killGroup(pid, 'SIGTERM')) return true
      try {
        entry.child.kill('SIGTERM')
        return true
      } catch {
        return false
      }
    },
    dispose() {
      for (const entry of jobs.values()) {
        if (entry.info.status === 'running') {
          if (!killGroup(entry.child.pid, 'SIGKILL')) {
            try {
              entry.child.kill('SIGKILL')
            } catch {}
          }
        }
        try {
          entry.logStream?.end()
        } catch {}
        settleWaiters(entry)
      }
    },
  }
}

export type { CreateBashJobsOptions }
export { createBashJobs, killGroup, resolveJobsDir }
