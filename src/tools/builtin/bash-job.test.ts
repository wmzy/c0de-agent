import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBashJobs } from '../../server/jobs/bash-jobs.js'
import type { BashJobs } from '../../shared/types/jobs.js'
import type { ToolContext } from '../../shared/types/tool.js'
import { bashJobTool } from './bash-job.js'

const cleanups: Array<() => void> = []

function setup(): { jobs: BashJobs; ctx: ToolContext; workDir: string } {
  const logDir = mkdtempSync(join(tmpdir(), 'c0de-bash-job-log-'))
  const workDir = mkdtempSync(join(tmpdir(), 'c0de-bash-job-work-'))
  const jobs = createBashJobs({ logDir })
  cleanups.push(() => {
    jobs.dispose()
    rmSync(logDir, { recursive: true, force: true })
    rmSync(workDir, { recursive: true, force: true })
  })
  const ctx: ToolContext = {
    cwd: workDir,
    session: { id: 's1', cwd: workDir },
    abort: new AbortController().signal,
    bashJobs: jobs,
  }
  return { jobs, ctx, workDir }
}

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

describe('bashJobTool', () => {
  it('declares auto permission', () => {
    expect(bashJobTool.name).toBe('bash_job')
    expect(bashJobTool.permission).toBe('auto')
  })

  it('lists empty jobs, waits for completion and reads output', async () => {
    const { jobs, ctx, workDir } = setup()
    const empty = await bashJobTool.execute({ op: 'list' }, ctx)
    expect(empty._tag).toBe('success')
    if (empty._tag === 'success') expect(empty.output).toContain('"jobs": []')

    const info = jobs.start({
      sessionId: 's1',
      command: 'echo started; sleep 0.1; echo finished',
      cwd: workDir,
    })
    const waited = await bashJobTool.execute({ op: 'wait', jobId: info.jobId, timeout: 5000 }, ctx)
    expect(waited._tag).toBe('success')
    if (waited._tag === 'success') {
      expect(waited.output).toContain('started')
      expect(waited.output).toContain('finished')
      expect(waited.output).toContain('exit=0')
      expect(waited.metadata).toMatchObject({ jobId: info.jobId, status: 'exited', exitCode: 0 })
    }
    const read = await bashJobTool.execute({ op: 'read', jobId: info.jobId }, ctx)
    expect(read._tag).toBe('success')
    if (read._tag === 'success') expect(read.output).toContain('finished')
    const list = await bashJobTool.execute({ op: 'list' }, ctx)
    expect(list._tag).toBe('success')
    if (list._tag === 'success') expect(list.output).toContain(info.jobId)
  })

  it('wait returns running metadata on timeout and kill terminates the job', async () => {
    const { jobs, ctx, workDir } = setup()
    const info = jobs.start({ sessionId: 's1', command: 'sleep 30', cwd: workDir })
    const waited = await bashJobTool.execute({ op: 'wait', jobId: info.jobId, timeout: 80 }, ctx)
    expect(waited._tag).toBe('success')
    if (waited._tag === 'success') {
      expect(waited.metadata).toMatchObject({ running: true })
      expect(waited.output).toContain('still running')
    }
    const killed = await bashJobTool.execute({ op: 'kill', jobId: info.jobId }, ctx)
    expect(killed._tag).toBe('success')
    if (killed._tag === 'success') {
      expect(killed.output).toContain('SIGTERM')
      expect(killed.metadata).toMatchObject({ killed: true })
    }
    const final = await jobs.wait(info.jobId, 3000)
    expect(final?.status).toBe('exited')
    expect(final?.signal).toBe('SIGTERM')
  })

  it('rejects unknown, cross-session, and missing jobIds; validates timeout', async () => {
    const { jobs, ctx, workDir } = setup()
    const unknown = await bashJobTool.execute({ op: 'read', jobId: 'nope' }, ctx)
    expect(unknown._tag).toBe('error')
    const info = jobs.start({ sessionId: 'other', command: 'sleep 0.1', cwd: workDir })
    await jobs.wait(info.jobId, 2000)
    const cross = await bashJobTool.execute({ op: 'read', jobId: info.jobId }, ctx)
    expect(cross._tag).toBe('error')
    const missing = await bashJobTool.execute({ op: 'kill' }, ctx)
    expect(missing._tag).toBe('error')
    const badTimeout = await bashJobTool.execute(
      { op: 'wait', jobId: info.jobId, timeout: -1 },
      ctx,
    )
    expect(badTimeout._tag).toBe('error')
    const noJobs = await bashJobTool.execute(
      { op: 'list' },
      {
        cwd: workDir,
        session: { id: 's1', cwd: workDir },
        abort: new AbortController().signal,
      },
    )
    expect(noJobs._tag).toBe('error')
  })
})
