import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBashJobs } from '../../server/jobs/bash-jobs.js'
import type { ToolContext } from '../../shared/types/tool.js'
import { bashTool } from './bash.js'
import { bashJobTool } from './bash-job.js'

let workDir: string
let ctx: ToolContext

beforeEach(async () => {
  workDir = join(tmpdir(), `bash-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  await mkdir(workDir, { recursive: true })
  ctx = {
    cwd: workDir,
    session: { id: 's1', cwd: workDir },
    abort: new AbortController().signal,
  }
})

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true })
})

describe('bashTool', () => {
  it('executes a simple command', async () => {
    const result = await bashTool.execute({ command: 'echo hello' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('hello')
    }
  })

  it('captures stdout and stderr', async () => {
    const result = await bashTool.execute({ command: 'echo out; echo err >&2' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('out')
      expect(result.output).toContain('err')
    }
  })

  it('decodes multibyte UTF-8 output split across chunks without corruption', async () => {
    const script =
      "const b=Buffer.from('你');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),100)"
    const result = await bashTool.execute({ command: `node -e "${script}"` }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toBe('你')
    }
  })

  it('uses custom cwd', async () => {
    await mkdir(join(workDir, 'sub'), { recursive: true })
    const result = await bashTool.execute({ command: 'pwd', cwd: join(workDir, 'sub') }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('sub')
    }
  })

  it('rejects a cwd that escapes the working directory via ..', async () => {
    const result = await bashTool.execute({ command: 'pwd', cwd: join('..', 'escape') }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('escapes the working directory')
    }
  })

  it('rejects an absolute cwd outside the working directory', async () => {
    const outside = join(
      tmpdir(),
      `bash-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    await mkdir(outside, { recursive: true })
    try {
      const result = await bashTool.execute({ command: 'pwd', cwd: outside }, ctx)
      expect(result._tag).toBe('error')
      if (result._tag === 'error') {
        expect(result.error).toContain('escapes the working directory')
      }
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('returns error for non-zero exit code', async () => {
    const result = await bashTool.execute({ command: 'exit 1' }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('exit code: 1')
    }
  })

  it('respects env vars', async () => {
    const result = await bashTool.execute(
      { command: 'echo $MY_VAR', env: { MY_VAR: 'test123' } },
      ctx,
    )
    expect(result._tag).toBe('success')
    if (result._tag === 'success') {
      expect(result.output).toContain('test123')
    }
  })

  it('respects timeout', async () => {
    const result = await bashTool.execute({ command: 'sleep 10', timeout: 100 }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error.toLowerCase()).toContain('timeout')
    }
  })

  it('treats timeout 0 as no timeout and rejects negative timeouts', async () => {
    const zero = await bashTool.execute({ command: 'echo hi', timeout: 0 }, ctx)
    expect(zero._tag).toBe('success')
    if (zero._tag === 'success') expect(zero.output).toContain('hi')
    const neg = await bashTool.execute({ command: 'echo hi', timeout: -5 }, ctx)
    expect(neg._tag).toBe('error')
    if (neg._tag === 'error') {
      expect(neg.error).toContain('timeout must be a positive integer')
    }
  })

  it('rejects a non-integer timeout instead of clamping to 1ms', async () => {
    const inf = await bashTool.execute(
      { command: 'echo hi', timeout: Number.POSITIVE_INFINITY },
      ctx,
    )
    expect(inf._tag).toBe('error')
    if (inf._tag === 'error') {
      expect(inf.error).toContain('timeout must be a positive integer')
    }
  })

  it('rejects a timeout above the 32-bit timer ceiling instead of killing instantly', async () => {
    const result = await bashTool.execute({ command: 'sleep 10', timeout: 2 ** 31 }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('timeout must be a positive integer')
    }
  })

  it('reports a signal-killed command as an error instead of success with exit code 0', async () => {
    const result = await bashTool.execute({ command: 'echo partial; kill -9 $$' }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') {
      expect(result.error).toContain('SIGKILL')
      expect(result.error).toContain('partial')
    }
  })

  it('handles abort signal', async () => {
    const ac = new AbortController()
    const abortCtx: ToolContext = {
      cwd: workDir,
      session: { id: 's1', cwd: workDir },
      abort: ac.signal,
    }
    const promise = bashTool.execute({ command: 'sleep 5' }, abortCtx)
    setTimeout(() => ac.abort(), 50)
    const result = await promise
    expect(result._tag).toBe('error')
  })

  it('includes exit code in metadata', async () => {
    const result = await bashTool.execute({ command: 'true' }, ctx)
    expect(result._tag).toBe('success')
    if (result._tag === 'success' && result.metadata) {
      expect(result.metadata.exitCode).toBe(0)
    }
  })

  it('caps captured output and reports dropped chars', async () => {
    const result = await bashTool.execute(
      { command: `node -e "process.stdout.write('x'.repeat(2000000))"`, timeout: 60_000 },
      ctx,
    )
    expect(result._tag).toBe('success')
    if (result._tag === 'success' && result.metadata) {
      expect(result.output.length).toBeLessThan(2_000_000)
      expect(result.metadata.droppedOutputChars).toBeGreaterThan(0)
    }
  })

  it('has correct tool definition', () => {
    expect(bashTool.name).toBe('bash')
    expect(bashTool.permission).toBe('ask')
    expect(bashTool.description).toContain('background')
  })

  it('background:true returns immediately with a jobId that bash_job can read and wait on', async () => {
    const logDir = join(
      tmpdir(),
      `bash-job-log-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    const jobs = createBashJobs({ logDir })
    try {
      const jobCtx: ToolContext = { ...ctx, bashJobs: jobs }
      const started = await bashTool.execute(
        { command: 'echo bg-start; sleep 0.15; echo bg-end', background: true },
        jobCtx,
      )
      expect(started._tag).toBe('success')
      if (started._tag !== 'success') return
      const jobId = started.metadata?.jobId as string
      expect(jobId).toBeTruthy()
      expect(started.metadata).toMatchObject({ background: true })

      const read = await bashJobTool.execute({ op: 'read', jobId }, jobCtx)
      expect(read._tag).toBe('success')
      const waited = await bashJobTool.execute({ op: 'wait', jobId, timeout: 5000 }, jobCtx)
      expect(waited._tag).toBe('success')
      if (waited._tag === 'success') {
        expect(waited.output).toContain('bg-start')
        expect(waited.output).toContain('bg-end')
        expect(waited.metadata).toMatchObject({ status: 'exited', exitCode: 0 })
      }
    } finally {
      jobs.dispose()
      await rm(logDir, { recursive: true, force: true })
    }
  })

  it('moves a long foreground command to the background after the auto-background window', async () => {
    const prev = process.env.C0DE_BASH_BACKGROUND_AFTER_MS
    process.env.C0DE_BASH_BACKGROUND_AFTER_MS = '100'
    const logDir = join(
      tmpdir(),
      `bash-autobg-log-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    const jobs = createBashJobs({ logDir })
    try {
      const jobCtx: ToolContext = { ...ctx, bashJobs: jobs }
      const result = await bashTool.execute(
        { command: 'echo early; sleep 0.35; echo late' },
        jobCtx,
      )
      expect(result._tag).toBe('success')
      if (result._tag !== 'success') return
      expect(result.metadata).toMatchObject({ background: true, running: true })
      const jobId = result.metadata?.jobId as string
      expect(result.output).toContain('moved to background job')
      const waited = await bashJobTool.execute({ op: 'wait', jobId, timeout: 5000 }, jobCtx)
      expect(waited._tag).toBe('success')
      if (waited._tag === 'success') {
        expect(waited.output).toContain('early')
        expect(waited.output).toContain('late')
        expect(waited.metadata).toMatchObject({ status: 'exited', exitCode: 0 })
      }
    } finally {
      if (prev === undefined) delete process.env.C0DE_BASH_BACKGROUND_AFTER_MS
      else process.env.C0DE_BASH_BACKGROUND_AFTER_MS = prev
      jobs.dispose()
      await rm(logDir, { recursive: true, force: true })
    }
  })

  it('rejects background:true when the runtime has no job manager', async () => {
    const result = await bashTool.execute({ command: 'echo hi', background: true }, ctx)
    expect(result._tag).toBe('error')
    if (result._tag === 'error') expect(result.error).toContain('background jobs')
  })

  it('with manager: timeout kills the job and returns partial output', async () => {
    const logDir = join(
      tmpdir(),
      `bash-timeout-log-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    )
    const jobs = createBashJobs({ logDir })
    try {
      const jobCtx: ToolContext = { ...ctx, bashJobs: jobs }
      const result = await bashTool.execute(
        { command: 'echo partial; sleep 5', timeout: 100 },
        jobCtx,
      )
      expect(result._tag).toBe('error')
      if (result._tag === 'error') {
        expect(result.error).toContain('timeout')
        expect(result.error).toContain('partial')
      }
    } finally {
      jobs.dispose()
      await rm(logDir, { recursive: true, force: true })
    }
  })
})
