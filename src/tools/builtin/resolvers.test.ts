import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBashJobs } from '../../server/jobs/bash-jobs.js'
import type { URLResolveContext } from '../../shared/types/tool.js'
import { resolveURL } from '../resolver.js'
import {
  createDefaultURLRegistry,
  createFileResolver,
  createProcResolver,
  createSkillResolver,
} from './resolvers.js'

function ctxAt(cwd: string): URLResolveContext {
  return { cwd, session: { id: 's1', cwd } }
}

async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), `c0de-resolver-${Date.now()}-`))
}

describe('file resolver', () => {
  it('reads a file by relative file:// URL', async () => {
    const cwd = await tmp()
    await writeFile(join(cwd, 'main.ts'), 'export const x = 1')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, 'file://main.ts', ctxAt(cwd))
    expect(res._tag).toBe('ok')
    if (res._tag === 'ok') expect(res.content).toBe('export const x = 1')
  })

  it('reads a file by absolute file:// URL when the path is inside cwd', async () => {
    const cwd = await tmp()
    const abs = join(cwd, 'sub', 'a.txt')
    await mkdir(join(cwd, 'sub'))
    await writeFile(abs, 'hello')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, `file://${abs}`, ctxAt(cwd))
    expect(res._tag).toBe('ok')
    if (res._tag === 'ok') expect(res.content).toBe('hello')
  })

  it('rejects absolute file:// paths outside the working directory', async () => {
    const cwd = await tmp()
    const outside = await tmp()
    await writeFile(join(outside, 'secret.txt'), 's3cret')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, `file://${join(outside, 'secret.txt')}`, ctxAt(cwd))
    expect(res._tag).toBe('error')
  })

  it('rejects ../ traversal outside the working directory', async () => {
    const parent = await tmp()
    const cwd = join(parent, 'work')
    await mkdir(cwd, { recursive: true })
    await writeFile(join(parent, 'secret.txt'), 's3cret')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, 'file://../secret.txt', ctxAt(cwd))
    expect(res._tag).toBe('error')
  })

  it('returns error when the file does not exist', async () => {
    const cwd = await tmp()
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, 'file://missing.ts', ctxAt(cwd))
    expect(res._tag).toBe('error')
  })
})

describe('skill resolver', () => {
  it('reads a project skill from .c0de/skills/<name>.md', async () => {
    const cwd = await tmp()
    await mkdir(join(cwd, '.c0de', 'skills'), { recursive: true })
    await writeFile(join(cwd, '.c0de', 'skills', 'brainstorming.md'), '# Skill\nstep 1')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, 'skill://brainstorming', ctxAt(cwd))
    expect(res._tag).toBe('ok')
    if (res._tag === 'ok') expect(res.content).toContain('step 1')
  })

  it('reads a project skill from .c0de/skills/<name>/SKILL.md', async () => {
    const cwd = await tmp()
    await mkdir(join(cwd, '.c0de', 'skills', 'tdd'), { recursive: true })
    await writeFile(join(cwd, '.c0de', 'skills', 'tdd', 'SKILL.md'), '# TDD')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, 'skill://tdd', ctxAt(cwd))
    expect(res._tag).toBe('ok')
    if (res._tag === 'ok') expect(res.content).toContain('TDD')
  })

  it('falls back to the global config dir skills/<name>.md', async () => {
    const cwd = await tmp()
    const globalDir = await tmp()
    await mkdir(join(globalDir, 'skills'), { recursive: true })
    await writeFile(join(globalDir, 'skills', 'global.md'), '# Global skill')
    const reg = createURLRegistryWithSkill({ globalConfigDir: globalDir })
    const res = await resolveURL(reg, 'skill://global', ctxAt(cwd))
    expect(res._tag).toBe('ok')
    if (res._tag === 'ok') expect(res.content).toContain('Global skill')
  })

  it('honors C0DE_CONFIG_DIR for global skills (与 discoverSkills 同口径)', async () => {
    const cwd = await tmp()
    const globalDir = await tmp()
    await mkdir(join(globalDir, 'skills'), { recursive: true })
    await writeFile(join(globalDir, 'skills', 'envdir.md'), '# Env-dir skill')
    const prev = process.env.C0DE_CONFIG_DIR
    process.env.C0DE_CONFIG_DIR = globalDir
    try {
      const reg = createDefaultURLRegistry()
      const res = await resolveURL(reg, 'skill://envdir', ctxAt(cwd))
      expect(res._tag).toBe('ok')
      if (res._tag === 'ok') expect(res.content).toContain('Env-dir skill')
    } finally {
      if (prev === undefined) delete process.env.C0DE_CONFIG_DIR
      else process.env.C0DE_CONFIG_DIR = prev
    }
  })

  it('returns error when the skill is nowhere to be found', async () => {
    const cwd = await tmp()
    const globalDir = await tmp()
    const reg = createURLRegistryWithSkill({ globalConfigDir: globalDir })
    const res = await resolveURL(reg, 'skill://nonexistent', ctxAt(cwd))
    expect(res._tag).toBe('error')
  })

  it('project skill takes precedence over global skill', async () => {
    const cwd = await tmp()
    const globalDir = await tmp()
    await mkdir(join(cwd, '.c0de', 'skills'), { recursive: true })
    await mkdir(join(globalDir, 'skills'), { recursive: true })
    await writeFile(join(cwd, '.c0de', 'skills', 'dup.md'), 'PROJECT')
    await writeFile(join(globalDir, 'skills', 'dup.md'), 'GLOBAL')
    const reg = createURLRegistryWithSkill({ globalConfigDir: globalDir })
    const res = await resolveURL(reg, 'skill://dup', ctxAt(cwd))
    expect(res._tag).toBe('ok')
    if (res._tag === 'ok') expect(res.content).toBe('PROJECT')
  })

  it('rejects ../ traversal in skill names', async () => {
    const cwd = await tmp()
    await mkdir(join(cwd, '.c0de'), { recursive: true })
    await writeFile(join(cwd, '.c0de', 'config.md'), 'cfg')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, 'skill://../config', ctxAt(cwd))
    expect(res._tag).toBe('error')
  })

  it('rejects absolute paths in skill names', async () => {
    const cwd = await tmp()
    const elsewhere = await tmp()
    await writeFile(join(elsewhere, 'loot.md'), 'loot')
    const reg = createDefaultURLRegistry()
    const res = await resolveURL(reg, `skill://${join(elsewhere, 'loot')}`, ctxAt(cwd))
    expect(res._tag).toBe('error')
  })

  it('rejects dot segments in skill names', async () => {
    const cwd = await tmp()
    const reg = createDefaultURLRegistry()
    expect((await resolveURL(reg, 'skill://..', ctxAt(cwd)))._tag).toBe('error')
    expect((await resolveURL(reg, 'skill://.', ctxAt(cwd)))._tag).toBe('error')
  })
})

describe('createDefaultURLRegistry', () => {
  it('registers both file and skill schemes', async () => {
    const reg = createDefaultURLRegistry()
    expect(reg.resolvers.has('file')).toBe(true)
    expect(reg.resolvers.has('skill')).toBe(true)
  })

  it('exposes the individual resolvers via factories', () => {
    expect(createFileResolver().scheme).toBe('file')
    expect(createSkillResolver().scheme).toBe('skill')
    expect(createProcResolver().scheme).toBe('proc')
  })
})

describe('proc resolver', () => {
  it('returns status and tail output for a finished job, scoped to its session', async () => {
    const cwd = await tmp()
    const logDir = await tmp()
    const jobs = createBashJobs({ logDir })
    try {
      const info = jobs.start({ sessionId: 's1', command: 'echo proc-hello', cwd })
      await jobs.wait(info.jobId, 5000)
      const reg = createDefaultURLRegistry({ bashJobs: jobs })
      const res = await resolveURL(reg, `proc://${info.jobId}`, ctxAt(cwd))
      expect(res._tag).toBe('ok')
      if (res._tag === 'ok') {
        expect(res.content).toContain('proc-hello')
        expect(res.content).toContain('exited')
        expect(res.content).toContain('exit=0')
      }
      const other = await resolveURL(reg, `proc://${info.jobId}`, {
        cwd,
        session: { id: 's2', cwd },
      })
      expect(other._tag).toBe('error')
    } finally {
      jobs.dispose()
      await rm(logDir, { recursive: true, force: true })
    }
  })

  it('rejects empty ids, unknown jobs, and missing manager', async () => {
    const cwd = await tmp()
    const logDir = await tmp()
    const jobs = createBashJobs({ logDir })
    try {
      const reg = createDefaultURLRegistry({ bashJobs: jobs })
      expect((await resolveURL(reg, 'proc://', ctxAt(cwd)))._tag).toBe('error')
      expect((await resolveURL(reg, 'proc://missing', ctxAt(cwd)))._tag).toBe('error')
    } finally {
      jobs.dispose()
      await rm(logDir, { recursive: true, force: true })
    }
    await expect(createProcResolver().resolve('proc://any', ctxAt(cwd))).rejects.toThrow(
      /available|requires/,
    )
  })
})

function createURLRegistryWithSkill(opts: { globalConfigDir: string }) {
  const reg = createDefaultURLRegistry({ globalConfigDir: opts.globalConfigDir })
  return reg
}
