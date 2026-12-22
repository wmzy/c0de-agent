import { readFile, stat } from 'node:fs/promises'
import { relative } from 'node:path'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage, escapeRegex } from '../../shared/utils/string.js'
import { computeHash } from '../hashline/index.js'
import type { GrepInput, GrepMatch } from '../types.js'
import { resolveToolPath } from './paths.js'
import { skipIgnoredDirs, walkFiles } from './walk.js'

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.mdx',
  '.txt',
  '.css',
  '.scss',
  '.html',
  '.htm',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.env',
  '.sh',
  '.bash',
  '.zsh',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.php',
  '.swift',
  '.sql',
  '.graphql',
  '.gql',
  '.vue',
  '.svelte',
  '.astro',
])

const MAX_FILE_SIZE = 1024 * 1024

export function buildGrepRegex(
  pattern: string,
  opts: { caseSensitive?: boolean; literalFallback?: boolean } = {},
): RegExp {
  const flags = opts.caseSensitive === false ? 'i' : ''
  try {
    return new RegExp(pattern, flags)
  } catch (err) {
    if (opts.literalFallback) return new RegExp(escapeRegex(pattern), flags)
    throw err
  }
}

export function splitGrepLines(content: string): string[] {
  const lines = content.split('\n')
  if (!content.includes('\r\n')) return lines
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

async function walkForFiles(dir: string): Promise<string[]> {
  const results: string[] = []
  await walkFiles(dir, { skipDir: skipIgnoredDirs }, (fullPath, name) => {
    const dot = name.lastIndexOf('.')
    const ext = dot === -1 ? '' : name.slice(dot)
    if (TEXT_EXTENSIONS.has(ext) || ext === '') {
      results.push(fullPath)
    }
  })
  return results
}

export const grepTool: ToolDef = {
  name: 'grep',
  description:
    'Search file contents using regex. Searches recursively across text files, skipping ignored directories (node_modules, .git, build output). Returns groups of matching lines with file and line number, each group preceded by a `[path#short-hash]` header whose hash anchors hashline `edit` patches.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regular expression pattern.' },
      path: { type: 'string', description: 'Base directory to search (default: cwd).' },
      caseSensitive: { type: 'boolean', description: 'Case-sensitive search (default: true).' },
      maxResults: { type: 'integer', description: 'Maximum number of matches to return.' },
    },
    required: ['pattern'],
  },
  permission: 'auto',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { pattern, path, caseSensitive = true, maxResults = 200 } = input as GrepInput
    if (!Number.isInteger(maxResults) || maxResults < 1) {
      return {
        _tag: 'error',
        error: `grep: maxResults must be an integer >= 1, got ${maxResults}`,
      }
    }
    const basePath = resolveToolPath(ctx, path)
    if (typeof basePath !== 'string') return basePath

    let regex: RegExp
    try {
      regex = buildGrepRegex(pattern, { caseSensitive })
    } catch (error) {
      const message = errorMessage(error)
      return { _tag: 'error', error: `Invalid regex pattern: ${message}` }
    }

    try {
      const files = await walkForFiles(basePath)
      const matches: GrepMatch[] = []
      const grouped: { file: string; hash: string; lines: string[] }[] = []
      const max = maxResults
      let unreadableFiles = 0
      let truncated = false

      for (const filePath of files) {
        const info = await stat(filePath).catch(() => null)
        if (info === null || info.size > MAX_FILE_SIZE) continue
        const content = await readFile(filePath, 'utf-8').catch(() => {
          unreadableFiles += 1
          return null
        })
        if (content === null) continue
        const lines = splitGrepLines(content)
        const relPath = relative(basePath, filePath)
        const fileLines: string[] = []

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? ''
          const match = line.match(regex)
          if (!match) continue
          const text = line.trim()
          matches.push({
            file: relPath,
            line: i + 1,
            text,
            match: match[0] ?? '',
          })
          fileLines.push(`${relPath}:${i + 1}: ${text}`)
          if (matches.length >= max) {
            truncated = true
            break
          }
        }
        if (fileLines.length > 0) {
          grouped.push({ file: relPath, hash: computeHash(content), lines: fileLines })
        }
        if (truncated) break
      }

      const skippedNote =
        unreadableFiles > 0 ? `\n[${unreadableFiles} unreadable file(s) skipped]` : ''
      const output =
        grouped.map((g) => [`[${g.file}#${g.hash}]`, ...g.lines].join('\n')).join('\n') +
        skippedNote

      return {
        _tag: 'success',
        output,
        metadata: {
          count: matches.length,
          truncated: matches.length >= max,
          ...(unreadableFiles > 0 ? { unreadableFiles } : {}),
        },
      }
    } catch (error) {
      const message = errorMessage(error)
      return { _tag: 'error', error: `Grep failed: ${message}` }
    }
  },
}
