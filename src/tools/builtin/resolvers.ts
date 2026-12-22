import { readFile } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
import { resolveGlobalConfigDir } from '../../core/config.js'
import type { DB } from '../../db/client.js'
import type { BashJobs } from '../../shared/types/jobs.js'
import type { URLRegistry, URLResolver } from '../../shared/types/tool.js'
import { createURLRegistry, registerURLResolver } from '../resolver.js'
import { createAgentResolver, stripScheme } from './agent-resolver.js'
import { createConflictResolver } from './conflict-resolver.js'
import { createGhResolver } from './gh-resolver.js'
import { resolveToolPath } from './paths.js'

async function readOrFail(path: string): Promise<string> {
  return readFile(path, 'utf-8')
}

function createFileResolver(): URLResolver {
  return {
    scheme: 'file',
    resolve: async (url, ctx) => {
      const rest = stripScheme(url)
      const path = resolveToolPath(ctx, rest, { label: 'file:// path' })
      if (typeof path !== 'string') throw new Error(path.error)
      return readOrFail(path)
    },
  }
}

async function firstExistingFile(candidates: string[]): Promise<string | null> {
  for (const c of candidates) {
    try {
      await readFile(c, 'utf-8')
      return c
    } catch {}
  }
  return null
}

function createSkillResolver(opts?: { globalConfigDir?: string }): URLResolver {
  return {
    scheme: 'skill',
    resolve: async (url, ctx) => {
      const name = stripScheme(url)
      if (!name) throw new Error('skill URL requires a name, e.g. skill://brainstorming')
      if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
        throw new Error(`Invalid skill name "${name}": must be a single path segment (no /, ..)`)
      }
      const globalDir = opts?.globalConfigDir ?? resolveGlobalConfigDir()
      const candidates = [
        resolvePath(ctx.cwd, '.c0de', 'skills', `${name}.md`),
        resolvePath(ctx.cwd, '.c0de', 'skills', name, 'SKILL.md'),
        resolvePath(globalDir, 'skills', `${name}.md`),
        resolvePath(globalDir, 'skills', name, 'SKILL.md'),
      ]
      const found = await firstExistingFile(candidates)
      if (!found) {
        throw new Error(
          `Skill "${name}" not found. Looked in:\n${candidates.map((c) => `  - ${c}`).join('\n')}`,
        )
      }
      return readOrFail(found)
    },
  }
}

function createProcResolver(bashJobs?: BashJobs): URLResolver {
  return {
    scheme: 'proc',
    resolve: async (url, ctx) => {
      const jobId = stripScheme(url).trim()
      if (!jobId) throw new Error('proc URL requires a job id, e.g. proc://<jobId>')
      if (!bashJobs) throw new Error('Background jobs are not available in this runtime')
      const job = bashJobs.get(jobId)
      if (!job || job.sessionId !== ctx.session.id) {
        throw new Error(`Job "${jobId}" not found`)
      }
      const read = bashJobs.read(jobId)
      const exit =
        job.status === 'exited'
          ? `exit=${job.exitCode ?? 'null'}${job.signal ? ` signal=${job.signal}` : ''}`
          : 'running'
      const lines = [
        `Job ${job.jobId}: ${job.status} (${exit})`,
        `Command: ${job.command}`,
        `Cwd: ${job.cwd}`,
        `Log: ${read?.logPath ?? ''}`,
      ]
      if (read?.truncated) {
        lines.push(`[output truncated: head+tail shown, ${read.omittedBytes} bytes omitted]`)
      }
      lines.push('', read?.output ?? '')
      return lines.join('\n')
    },
  }
}

function createDefaultURLRegistry(opts?: {
  globalConfigDir?: string
  db?: DB
  bashJobs?: BashJobs
}): URLRegistry {
  const reg = createURLRegistry()
  registerURLResolver(reg, createFileResolver())
  registerURLResolver(reg, createSkillResolver(opts))
  registerURLResolver(reg, createConflictResolver())
  if (opts?.db) {
    registerURLResolver(reg, createAgentResolver({ db: opts.db }))
  }
  if (opts?.bashJobs) {
    registerURLResolver(reg, createProcResolver(opts.bashJobs))
  }
  const gh = createGhResolver()
  registerURLResolver(reg, gh.issueResolver)
  registerURLResolver(reg, gh.prResolver)
  return reg
}

export { createDefaultURLRegistry, createFileResolver, createProcResolver, createSkillResolver }
