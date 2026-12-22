import { MAX_TIMER_MS } from '../../shared/timer.js'
import type { BashJobInfo } from '../../shared/types/jobs.js'
import type { ToolContext, ToolDef, ToolResult } from '../../shared/types/tool.js'
import type { BashJobInput } from '../types.js'

const DEFAULT_WAIT_TIMEOUT_MS = 30_000

function summarizeJob(job: BashJobInfo): Record<string, unknown> {
  return {
    jobId: job.jobId,
    command: job.command,
    cwd: job.cwd,
    status: job.status,
    exitCode: job.exitCode,
    ...(job.signal ? { signal: job.signal } : {}),
    startedAt: job.startedAt,
    ...(job.endedAt ? { endedAt: job.endedAt } : {}),
    ...(job.error ? { error: job.error } : {}),
  }
}

function formatRead(
  job: BashJobInfo,
  output: string,
  truncated: boolean,
  omittedBytes: number,
  logPath: string,
): string {
  const exit =
    job.status === 'exited'
      ? `exit=${job.exitCode ?? 'null'}${job.signal ? ` signal=${job.signal}` : ''}`
      : `exit=pending`
  const lines = [
    `Job ${job.jobId}: ${job.status} (${exit})`,
    `Command: ${job.command}`,
    `Log: ${logPath}`,
  ]
  if (truncated) lines.push(`[output truncated: head+tail shown, ${omittedBytes} bytes omitted]`)
  lines.push('', output || '(no output)')
  return lines.join('\n')
}

function ownedJob(
  ctx: ToolContext,
  jobId: string | undefined,
): { ok: true; job: BashJobInfo } | { ok: false; result: ToolResult } {
  if (!jobId)
    return {
      ok: false,
      result: { _tag: 'error', error: 'bash_job: jobId is required for this op' },
    }
  const jobs = ctx.bashJobs
  if (!jobs) {
    return {
      ok: false,
      result: { _tag: 'error', error: 'bash_job: background jobs are not enabled in this runtime' },
    }
  }
  const job = jobs.get(jobId)
  if (!job || job.sessionId !== ctx.session.id) {
    return {
      ok: false,
      result: { _tag: 'error', error: `bash_job: job "${jobId}" not found in this session` },
    }
  }
  return { ok: true, job }
}

const bashJobTool: ToolDef = {
  name: 'bash_job',
  description:
    'Manage background bash jobs in this session. ops: list (all jobs), read (status + head/tail output), wait (block until exit or timeout, default 30000ms; 0 waits until exit), kill (terminate process group). Jobs come from bash with background:true or foreground commands auto-backgrounded after 60s.',
  permission: 'auto',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['op'],
    properties: {
      op: { type: 'string', enum: ['list', 'read', 'wait', 'kill'] },
      jobId: { type: 'string', description: 'Job id (required for read/wait/kill).' },
      timeout: {
        type: 'integer',
        description: 'wait timeout in ms (default 30000; 0 waits indefinitely).',
      },
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const { op, jobId, timeout } = input as BashJobInput
    const jobs = ctx.bashJobs
    if (!jobs) {
      return { _tag: 'error', error: 'bash_job: background jobs are not enabled in this runtime' }
    }
    if (op === 'list') {
      const list = jobs.list(ctx.session.id).map(summarizeJob)
      return { _tag: 'success', output: JSON.stringify({ jobs: list }, null, 2) }
    }
    const owned = ownedJob(ctx, jobId)
    if (!owned.ok) return owned.result
    const id = owned.job.jobId
    if (op === 'read') {
      const read = jobs.read(id)
      if (!read) return { _tag: 'error', error: `bash_job: job "${id}" disappeared` }
      return {
        _tag: 'success',
        output: formatRead(read.job, read.output, read.truncated, read.omittedBytes, read.logPath),
        metadata: { jobId: id, status: read.job.status, exitCode: read.job.exitCode },
      }
    }
    if (op === 'wait') {
      const waitTimeout = timeout === undefined ? DEFAULT_WAIT_TIMEOUT_MS : timeout
      if (!Number.isInteger(waitTimeout) || waitTimeout < 0 || waitTimeout > MAX_TIMER_MS) {
        return {
          _tag: 'error',
          error: `bash_job: timeout must be a non-negative integer (milliseconds, max ${MAX_TIMER_MS}), got ${waitTimeout}`,
        }
      }
      const waited = await jobs.wait(id, waitTimeout, ctx.abort)
      if (!waited) return { _tag: 'error', error: `bash_job: job "${id}" disappeared` }
      const read = jobs.read(id)
      if (!read) return { _tag: 'error', error: `bash_job: job "${id}" disappeared` }
      const suffix = read.job.status === 'running' ? `\n[still running after ${waitTimeout}ms]` : ''
      return {
        _tag: 'success',
        output: `${formatRead(read.job, read.output, read.truncated, read.omittedBytes, read.logPath)}${suffix}`,
        metadata: {
          jobId: id,
          status: read.job.status,
          exitCode: read.job.exitCode,
          running: read.job.status === 'running',
        },
      }
    }
    if (op === 'kill') {
      if (owned.job.status === 'exited') {
        return {
          _tag: 'success',
          output: `Job ${id} already exited (exit=${owned.job.exitCode ?? 'null'}).`,
          metadata: { jobId: id, killed: false },
        }
      }
      const killed = jobs.kill(id)
      if (!killed) {
        return { _tag: 'error', error: `bash_job: failed to kill job "${id}"` }
      }
      return {
        _tag: 'success',
        output: `Sent SIGTERM to job ${id}.`,
        metadata: { jobId: id, killed: true },
      }
    }
    return { _tag: 'error', error: `bash_job: unknown op "${String(op)}"` }
  },
}

export { bashJobTool }
