import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBashJobs, resolveJobsDir } from './bash-jobs.js'

const dirs: string[] = []

function tmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'c0de-jobs-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function waitForFile(path: string, timeoutMs = 2000): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const content = readFileSync(path, 'utf8')
      if (content.length > 0) return content
    }
    await new Promise((r) => setTimeout(r, 20))
  }
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

describe('createBashJobs', () => {
  it('starts a detached job, records status and full output log, and resolves wait', async () => {
    const logDir = tmpDir()
    const jobs = createBashJobs({ logDir })
    try {
      const cwd = tmpDir()
      const info = jobs.start({
        sessionId: 's1',
        command: 'echo job-hello; echo job-err >&2',
        cwd,
      })
      expect(info.status).toBe('running')
      const waited = await jobs.wait(info.jobId, 5000)
      expect(waited?.status).toBe('exited')
      expect(waited?.exitCode).toBe(0)
      const read = jobs.read(info.jobId)
      expect(read?.output).toContain('job-hello')
      expect(read?.output).toContain('job-err')
      expect(read?.logPath.startsWith(logDir)).toBe(true)
      expect(await waitForFile(read?.logPath ?? '')).toContain('job-hello')
      const list = jobs.list('s1')
      expect(list.map((j) => j.jobId)).toContain(info.jobId)
      expect(jobs.list('other-session')).toEqual([])
    } finally {
      jobs.dispose()
    }
  })

  it('kills a running job process group and reports the signal', async () => {
    const logDir = tmpDir()
    const jobs = createBashJobs({ logDir })
    try {
      const cwd = tmpDir()
      const info = jobs.start({ sessionId: 's1', command: 'sleep 30', cwd })
      expect(jobs.kill(info.jobId)).toBe(true)
      const waited = await jobs.wait(info.jobId, 5000)
      expect(waited?.status).toBe('exited')
      expect(waited?.signal).toBe('SIGTERM')
      expect(jobs.kill(info.jobId)).toBe(false)
    } finally {
      jobs.dispose()
    }
  })

  it('wait returns running info after timeout and undefined for unknown jobs', async () => {
    const logDir = tmpDir()
    const jobs = createBashJobs({ logDir })
    try {
      const info = jobs.start({ sessionId: 's1', command: 'sleep 30', cwd: tmpDir() })
      const waited = await jobs.wait(info.jobId, 100)
      expect(waited?.status).toBe('running')
      expect(await jobs.wait('missing', 100)).toBeUndefined()
      const ac = new AbortController()
      const aborted = jobs.wait(info.jobId, 0, ac.signal)
      ac.abort()
      await expect(aborted).resolves.toMatchObject({ status: 'running' })
    } finally {
      jobs.dispose()
    }
  })

  it('resolves default jobs dir from C0DE_DB_DIR', () => {
    const prev = process.env.C0DE_DB_DIR
    process.env.C0DE_DB_DIR = '/tmp/custom-data'
    try {
      expect(resolveJobsDir()).toBe('/tmp/custom-data/jobs')
    } finally {
      if (prev === undefined) delete process.env.C0DE_DB_DIR
      else process.env.C0DE_DB_DIR = prev
    }
  })
})
