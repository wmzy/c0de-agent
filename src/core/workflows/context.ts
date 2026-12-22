import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { SubAgentRequest, SubAgentResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'
import { globToRegex } from '../../tools/builtin/glob.js'
import { buildGrepRegex, splitGrepLines } from '../../tools/builtin/grep.js'
import { walkFiles } from '../../tools/builtin/walk.js'
import { getLogger } from '../logger.js'
import type { AgentDependencies, AgentState } from '../types.js'
import type { WorkflowAgentResult, WorkflowContext } from './types.js'

const logger = getLogger('core.workflow')

type BuildContextOpts = {
  deps: AgentDependencies
  parent: AgentState
  args: string
  onProgress: (message: string, detail?: unknown) => void
  projectName?: string
  runSubAgentFn?: (request: SubAgentRequest) => Promise<SubAgentResult>
}

function mapResult(result: SubAgentResult): WorkflowAgentResult {
  if (result._tag === 'success') {
    return { ok: true, output: result.output, data: result.data }
  }
  if (result._tag === 'error') {
    return { ok: false, error: result.error }
  }
  return { ok: false, error: 'subagent returned running (background not supported in workflows)' }
}

function buildWorkflowContext(opts: BuildContextOpts): WorkflowContext {
  const { deps, parent, args, onProgress, projectName, runSubAgentFn } = opts
  const rootDir = deps.cwd

  const doRunSubAgent =
    runSubAgentFn ??
    (async (request: SubAgentRequest) => {
      const { runSubAgent } = await import('../loop.js')
      return runSubAgent(deps as Parameters<typeof runSubAgent>[0], parent, request)
    })

  return {
    project: {
      rootDir,
      name: projectName ?? 'project',
    },
    args,

    runSubagent: async (type, params) => {
      const result = await doRunSubAgent({
        agentType: type,
        prompt: params.assignment,
        description: params.description,
        model: params.model,
      })
      return mapResult(result)
    },

    runSubagents: async (type, tasks, context) => {
      const { runSubAgents } = await import('../loop/subagent.js')
      const requests: SubAgentRequest[] = tasks.map((task) => ({
        agentType: type,
        prompt: task.assignment,
        ...(task.description ? { description: task.description } : {}),
        ...(task.role ? { role: task.role } : {}),
        ...(context ? { context } : {}),
      }))
      const results = await runSubAgents(deps, parent, requests, doRunSubAgent)
      return results.map(mapResult)
    },

    progress: onProgress,

    utils: {
      glob: async (pattern: string) => {
        return globRecursive(rootDir, pattern)
      },

      grep: async (pattern: string, searchPath?: string) => {
        const baseDir = searchPath ? resolve(rootDir, searchPath) : rootDir
        return grepRecursive(baseDir, pattern, rootDir)
      },

      read: async (filePath: string, range?: { start: number; end: number }) => {
        const absPath = resolve(rootDir, filePath)
        const content = await readFile(absPath, 'utf-8')
        if (!range) return content
        const { start, end } = range
        if (!Number.isInteger(start) || start < 1 || !Number.isInteger(end) || end < start) {
          throw new Error(
            `utils.read: invalid range { start: ${start}, end: ${end} } — start/end 必须是整数，start >= 1 且 end >= start`,
          )
        }
        const lines = content.split('\n')
        return lines.slice(start - 1, end).join('\n')
      },

      splitByDirectory: async (dir: string, opts?: { depth?: number; ignore?: string[] }) => {
        return splitByDir(resolve(rootDir, dir), opts?.depth ?? 1, opts?.ignore ?? [])
      },

      parseJsonArray: parseJsonArrayFromResults,

      parseJsonObjects: parseJsonObjectsFromResults,
    },
  }
}

function parseJsonArrayFromResults(results: WorkflowAgentResult[], key: string): unknown[] {
  return results
    .filter((r) => r.ok)
    .flatMap((r) => {
      try {
        return (JSON.parse(r.output) as Record<string, unknown>)[key] ?? []
      } catch (e) {
        logger.warn(`[workflow] 子 agent 输出非 JSON，已跳过该结果: ${errorMessage(e)}`)
        return []
      }
    })
}

function parseJsonObjectsFromResults(results: WorkflowAgentResult[]): unknown[] {
  return results
    .filter((r) => r.ok)
    .map((r) => {
      try {
        return JSON.parse(r.output) as unknown
      } catch (e) {
        logger.warn(`[workflow] 子 agent 输出非 JSON，已跳过该结果: ${errorMessage(e)}`)
        return null
      }
    })
    .filter((v) => v !== null)
}

function makeSkipPredicate(ignore?: string[]): (name: string) => boolean {
  return (name) =>
    name.startsWith('.') || name === 'node_modules' || (ignore?.includes(name) ?? false)
}

async function walkTree(
  dir: string,
  opts: { ignore?: string[] },
  onFile: (fullPath: string, name: string) => Promise<void> | void,
): Promise<void> {
  const skip = makeSkipPredicate(opts.ignore)
  await walkFiles(dir, { skipDir: skip }, (fullPath, name) =>
    skip(name) ? undefined : onFile(fullPath, name),
  )
}

async function globRecursive(rootDir: string, pattern: string): Promise<string[]> {
  const results: string[] = []
  const regex = globToRegex(pattern)
  const matchRel = pattern.includes('/')

  await walkTree(rootDir, {}, (fullPath, name) => {
    const rel = relative(rootDir, fullPath)
    if (regex.test(matchRel ? rel : name)) {
      results.push(rel)
    }
  })
  return results
}

async function grepRecursive(
  baseDir: string,
  pattern: string,
  rootDir: string,
): Promise<Array<{ path: string; line: number; text: string }>> {
  const results: Array<{ path: string; line: number; text: string }> = []
  const regex = buildGrepRegex(pattern, { literalFallback: true })

  await walkTree(baseDir, {}, async (fullPath) => {
    try {
      const content = await readFile(fullPath, 'utf-8')
      const lines = splitGrepLines(content)
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? ''
        if (line && regex.test(line)) {
          results.push({
            path: relative(rootDir, fullPath),
            line: i + 1,
            text: line.trim(),
          })
        }
      }
    } catch {}
  })
  return results
}

async function splitByDir(
  rootDir: string,
  depth: number,
  ignore: string[],
): Promise<Array<{ name: string; path: string; files: string[] }>> {
  const modules: Array<{ name: string; path: string; files: string[] }> = []

  async function collectFiles(dir: string): Promise<string[]> {
    const files: string[] = []
    await walkTree(dir, { ignore }, (fullPath) => {
      files.push(relative(rootDir, fullPath))
    })
    return files
  }

  async function readSubdirs(dir: string): Promise<import('node:fs').Dirent[]> {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return []
    }
    const skip = makeSkipPredicate(ignore)
    return entries.filter((e) => e.isDirectory() && !skip(e.name))
  }

  async function pushModule(dir: string): Promise<void> {
    const rel = relative(rootDir, dir)
    modules.push({
      name: rel === '' ? 'root' : rel,
      path: dir,
      files: await collectFiles(dir),
    })
  }

  async function collectModules(currentDir: string, currentDepth: number): Promise<void> {
    if (currentDepth >= depth) {
      await pushModule(currentDir)
      return
    }

    const subdirs = await readSubdirs(currentDir)

    if (subdirs.length === 0) {
      await pushModule(currentDir)
      return
    }

    for (const subdir of subdirs) {
      await collectModules(join(currentDir, subdir.name), currentDepth + 1)
    }
  }

  await collectModules(rootDir, 0)
  return modules
}

export { buildWorkflowContext, parseJsonArrayFromResults, parseJsonObjectsFromResults }
