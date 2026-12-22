import { type ChildProcess, spawn } from 'node:child_process'
import { MAX_TIMER_MS } from '../../shared/timer.js'
import type { BashJobInfo, BashJobReadResult, BashJobs } from '../../shared/types/jobs.js'
import type { ToolContext, ToolDef, ToolResult } from '../../shared/types/tool.js'
import { createHeadTailBuffer } from '../../shared/utils/output-buffer.js'
import type { BashInput } from '../types.js'
import { resolveToolPath } from './paths.js'

const DEFAULT_TIMEOUT = 120_000
const DEFAULT_AUTO_BACKGROUND_MS = 60_000

function resolveAutoBackgroundMs(): number {
  const raw = process.env.C0DE_BASH_BACKGROUND_AFTER_MS
  if (raw === undefined) return DEFAULT_AUTO_BACKGROUND_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_AUTO_BACKGROUND_MS
  }
  return Math.min(parsed, MAX_TIMER_MS)
}

function killProcessTree(child: ChildProcess): void {
  try {
    if (child.pid) {
      process.kill(-child.pid, 'SIGKILL')
    }
  } catch {}
}

function jobExitResult(job: BashJobInfo, read: BashJobReadResult | undefined): ToolResult {
  const output = read?.output ?? ''
  if (job.signal) {
    return { _tag: 'error', error: `Command killed by signal ${job.signal}\n${output}` }
  }
  if (job.error && job.exitCode === null) {
    return { _tag: 'error', error: `Failed to spawn command: ${job.error}\n${output}` }
  }
  if (job.exitCode !== null && job.exitCode !== 0) {
    return { _tag: 'error', error: `Command failed with exit code: ${job.exitCode}\n${output}` }
  }
  return {
    _tag: 'success',
    output: output || '(no output)',
    metadata: {
      exitCode: job.exitCode ?? 0,
      ...(read && read.omittedBytes > 0 ? { droppedOutputChars: read.omittedBytes } : {}),
    },
  }
}

async function runWithJobs(
  jobs: BashJobs,
  ctx: ToolContext,
  opts: { command: string; workDir: string; timeoutMs: number; env?: Record<string, string> },
): Promise<ToolResult> {
  const info = jobs.start({
    sessionId: ctx.session.id,
    command: opts.command,
    cwd: opts.workDir,
    ...(opts.env ? { env: opts.env } : {}),
  })
  const jobId = info.jobId
  const autoBackgroundMs = resolveAutoBackgroundMs()
  const waitLimit =
    opts.timeoutMs > 0 ? Math.min(opts.timeoutMs, autoBackgroundMs) : autoBackgroundMs
  const waited = await jobs.wait(jobId, waitLimit, ctx.abort)
  if (!waited) {
    return { _tag: 'error', error: `Background job ${jobId} disappeared` }
  }
  const current = jobs.get(jobId) ?? waited
  if (current.status === 'exited') {
    return jobExitResult(current, jobs.read(jobId))
  }
  if (ctx.abort.aborted) {
    jobs.kill(jobId)
    return { _tag: 'error', error: 'Command aborted by user' }
  }
  const read = jobs.read(jobId)
  const partial = read?.output ?? ''
  if (opts.timeoutMs > 0 && opts.timeoutMs <= autoBackgroundMs) {
    jobs.kill(jobId)
    return {
      _tag: 'error',
      error: `Command timeout after ${opts.timeoutMs}ms\nPartial output:\n${partial}`,
    }
  }
  return {
    _tag: 'success',
    output: `Command moved to background job ${jobId} after ${waitLimit}ms (use bash_job list/read/wait/kill or read proc://${jobId}).\nPartial output:\n${partial || '(no output yet)'}`,
    metadata: { jobId, background: true, running: true },
  }
}

async function runDirect(
  ctx: ToolContext,
  opts: { command: string; workDir: string; timeoutMs: number; env?: Record<string, string> },
): Promise<ToolResult> {
  return new Promise<ToolResult>((resolvePromise) => {
    const childEnv = { ...process.env, ...opts.env }
    const child = spawn(opts.command, {
      cwd: opts.workDir,
      shell: true,
      env: childEnv,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const buffer = createHeadTailBuffer()
    let timedOut = false

    const append = (chunk: Buffer | string): void => {
      buffer.append(chunk)
    }
    child.stdout?.on('data', (data: Buffer | string) => append(data))
    child.stderr?.on('data', (data: Buffer | string) => append(data))

    let timer: ReturnType<typeof setTimeout> | undefined
    if (opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        killProcessTree(child)
      }, opts.timeoutMs)
    }

    const onAbort = () => {
      if (timer !== undefined) clearTimeout(timer)
      killProcessTree(child)
    }
    if (ctx.abort.aborted) {
      killProcessTree(child)
      resolvePromise({ _tag: 'error', error: 'Operation aborted before execution' })
      return
    }
    ctx.abort.addEventListener('abort', onAbort, { once: true })

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (timer !== undefined) clearTimeout(timer)
      ctx.abort.removeEventListener('abort', onAbort)
      const snapshot = buffer.snapshot()
      const output = snapshot.text

      if (ctx.abort.aborted) {
        resolvePromise({ _tag: 'error', error: 'Command aborted by user' })
        return
      }
      if (timedOut) {
        resolvePromise({
          _tag: 'error',
          error: `Command timeout after ${opts.timeoutMs}ms\nPartial output:\n${output}`,
        })
        return
      }
      if (signal !== null) {
        resolvePromise({
          _tag: 'error',
          error: `Command killed by signal ${signal}\n${output}`,
        })
        return
      }
      if (code !== null && code !== 0) {
        resolvePromise({
          _tag: 'error',
          error: `Command failed with exit code: ${code}\n${output}`,
        })
        return
      }
      resolvePromise({
        _tag: 'success',
        output: output || '(no output)',
        metadata: {
          exitCode: code ?? 0,
          ...(snapshot.omittedBytes > 0 ? { droppedOutputChars: snapshot.omittedBytes } : {}),
        },
      })
    })

    child.on('error', (err: Error) => {
      if (timer !== undefined) clearTimeout(timer)
      ctx.abort.removeEventListener('abort', onAbort)
      resolvePromise({ _tag: 'error', error: `Failed to spawn command: ${err.message}` })
    })
  })
}

export const bashTool: ToolDef = {
  name: 'bash',
  description:
    'Execute a shell command. Merges stdout+stderr with head+tail output preservation. Supports custom cwd, env, timeout (default 120s; 0 disables timeout), and background (returns jobId immediately). Foreground commands still running after 60s move to a background job automatically; manage jobs via bash_job or read proc://<jobId>. Returns exit code in metadata.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'Shell command to execute.' },
      cwd: { type: 'string', description: 'Working directory (default: ctx.cwd).' },
      timeout: {
        type: 'integer',
        description: 'Timeout in milliseconds (default: 120000; 0 disables timeout).',
      },
      env: {
        type: 'object',
        description: 'Additional environment variables.',
        additionalProperties: { type: 'string' },
      },
      background: {
        type: 'boolean',
        description: 'Start as a background job and return its jobId immediately.',
      },
    },
    required: ['command'],
  },
  permission: 'ask',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { command, cwd, timeout = DEFAULT_TIMEOUT, env, background } = input as BashInput
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > MAX_TIMER_MS) {
      return {
        _tag: 'error',
        error: `bash: timeout must be a positive integer (milliseconds, max ${MAX_TIMER_MS}; 0 disables timeout), got ${timeout}`,
      }
    }
    const resolvedCwd = resolveToolPath(ctx, cwd, { label: 'cwd' })
    if (typeof resolvedCwd !== 'string') return resolvedCwd
    const workDir = resolvedCwd

    if (background) {
      if (!ctx.bashJobs) {
        return {
          _tag: 'error',
          error: 'bash: background jobs are not enabled in this runtime',
        }
      }
      const info = ctx.bashJobs.start({
        sessionId: ctx.session.id,
        command,
        cwd: workDir,
        ...(env ? { env } : {}),
      })
      return {
        _tag: 'success',
        output: `Started background job ${info.jobId} (use bash_job list/read/wait/kill or read proc://${info.jobId})`,
        metadata: { jobId: info.jobId, background: true, startedAt: info.startedAt },
      }
    }

    if (ctx.bashJobs) {
      return runWithJobs(ctx.bashJobs, ctx, {
        command,
        workDir,
        timeoutMs: timeout,
        ...(env ? { env } : {}),
      })
    }
    return runDirect(ctx, { command, workDir, timeoutMs: timeout, ...(env ? { env } : {}) })
  },
}

export { DEFAULT_AUTO_BACKGROUND_MS, resolveAutoBackgroundMs }
