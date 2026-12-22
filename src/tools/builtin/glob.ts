import { relative } from 'node:path'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage, escapeRegex } from '../../shared/utils/string.js'
import type { GlobInput } from '../types.js'
import { resolveToolPath } from './paths.js'
import { skipIgnoredDirs, walkFiles } from './walk.js'

export function globToRegex(pattern: string): RegExp {
  return new RegExp(`^${globFragment(pattern)}$`)
}

function findBraceEnd(pattern: string, start: number): number {
  let depth = 0
  for (let i = start; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function splitBraceAlternatives(inner: string): string[] {
  const alts: string[] = []
  let depth = 0
  let inClass = false
  let current = ''
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i] ?? ''
    if (inClass) {
      if (c === ']') inClass = false
      current += c
      continue
    }
    if (c === '[') {
      inClass = true
      current += c
      if (inner[i + 1] === ']') {
        current += ']'
        i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    if (c === ',' && depth === 0) {
      alts.push(current)
      current = ''
      continue
    }
    current += c
  }
  alts.push(current)
  return alts
}

function globFragment(pattern: string, segStartAt0 = true): string {
  let re = ''
  let i = 0
  while (i < pattern.length) {
    const c = pattern[i] ?? ''
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        const prev = pattern[i - 1]
        const next = pattern[i + 2]
        const segStart = i === 0 ? segStartAt0 : prev === '/'
        const segEnd = next === undefined || next === '/'
        if (segStart && segEnd) {
          if (next === '/') {
            re += '(?:.*/)?'
            i += 3
          } else {
            re += '.*'
            i += 2
          }
        } else {
          re += '[^/]*'
          i += 2
        }
      } else {
        re += '[^/]*'
        i++
      }
    } else if (c === '?') {
      re += '[^/]'
      i++
    } else if (c === '{') {
      const end = findBraceEnd(pattern, i)
      if (end === -1) {
        re += '\\{'
        i++
      } else {
        const inner = pattern.slice(i + 1, end)
        const alts = splitBraceAlternatives(inner)
        if (alts.some((alt) => alt.length === 0)) {
          re += `\\{${escapeRegex(inner)}\\}`
        } else {
          const fragStartSeg = i === 0 ? segStartAt0 : pattern[i - 1] === '/'
          re += `(?:${alts.map((alt) => globFragment(alt, fragStartSeg)).join('|')})`
        }
        i = end + 1
      }
    } else if (c === '[') {
      let end = pattern.indexOf(']', i)
      if (end === i + 1) {
        const realEnd = pattern.indexOf(']', i + 2)
        if (realEnd !== -1) end = realEnd
      }
      if (end === -1) {
        re += '\\['
        i++
      } else {
        const inner = pattern.slice(i + 1, end)
        if (inner === '') {
          re += '\\[\\]'
          i = end + 1
          continue
        }
        let cls = inner
        if (cls.startsWith('!')) {
          if (cls.length === 1) {
            cls = '!'
          } else {
            cls = `^${cls.slice(1)}`
          }
        } else if (cls.startsWith('^')) {
          cls = `\\^${cls.slice(1)}`
        } else if (cls.startsWith(']')) {
          cls = `\\]${cls.slice(1)}`
        }
        try {
          new RegExp(`^[${cls}]$`)
          re += `[${cls}]`
        } catch {
          re += `\\[${escapeRegex(inner)}\\]`
        }
        i = end + 1
      }
    } else if ('.+^$()|\\'.includes(c)) {
      re += `\\${c}`
      i++
    } else {
      re += c
      i++
    }
  }
  return re
}

async function walkDir(dir: string, base: string): Promise<string[]> {
  const results: string[] = []
  await walkFiles(dir, { skipDir: skipIgnoredDirs }, (fullPath) => {
    results.push(relative(base, fullPath))
  })
  return results
}

export const globTool: ToolDef = {
  name: 'glob',
  description:
    'Find files matching a glob pattern. Supports *, **, ?, {a,b}. Searches recursively, skipping ignored directories (node_modules, .git, build output).',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob pattern (e.g. "src/**/*.ts").' },
      path: { type: 'string', description: 'Base directory to search (default: cwd).' },
    },
    required: ['pattern'],
  },
  permission: 'auto',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { pattern, path } = input as GlobInput
    const basePath = resolveToolPath(ctx, path)
    if (typeof basePath !== 'string') return basePath

    try {
      const regex = globToRegex(pattern)
      const files = await walkDir(basePath, basePath)
      const matched = files.filter((f) => regex.test(f)).sort()
      return {
        _tag: 'success',
        output: matched.join('\n'),
        metadata: { count: matched.length },
      }
    } catch (error) {
      const message = errorMessage(error)
      return { _tag: 'error', error: `Glob failed: ${message}` }
    }
  },
}
