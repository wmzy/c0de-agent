import { readdir, readFile, stat } from 'node:fs/promises'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'
import { computeHash } from '../hashline/index.js'
import { isURLPath, resolveURL } from '../resolver.js'
import type { ReadInput } from '../types.js'
import { formatConflictFooter, registerConflicts, scanConflictMarkers } from './conflict.js'
import { resolveToolPath } from './paths.js'

function applyRange(content: string, offset?: number, limit?: number): string {
  if (offset === undefined && limit === undefined) return content
  const lines = content.split('\n')
  const start = (offset ?? 1) - 1
  const end = limit !== undefined ? start + limit : lines.length
  return lines.slice(start, end).join('\n')
}

function splitContentLines(content: string): string[] {
  const lines = content.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

function formatLocalFile(path: string, content: string, offset?: number, limit?: number): string {
  const lines = splitContentLines(content)
  const start = (offset ?? 1) - 1
  const end = limit !== undefined ? start + limit : lines.length
  const selected = lines.slice(start, end)
  const firstLine = start + 1
  const body = selected.map((line, i) => `${firstLine + i}:${line}`)
  return [`[${path}#${computeHash(content)}]`, ...body].join('\n')
}

export const readTool: ToolDef = {
  name: 'read',
  description:
    'Read file content, or list a directory (entries with trailing `/` on subdirectories). File reads emit a `[path#short-hash]` header followed by 1-based numbered lines (`N:content`); the hash anchors hashline `edit` patches. Supports optional offset (1-indexed line number) and limit (number of lines). Also resolves internal URL schemes: skill://name, conflict://N (merge conflict block views), agent://<id>/<json-path> (sub-agent output), issue://N and pr://N (GitHub via gh CLI; pr://N/diff for the patch); URL reads return plain content without numbering. Files with unresolved merge conflict markers get a `[conflict]` footer with conflict://<id> handles for inspecting and resolving each block.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (relative to cwd or absolute).' },
      offset: { type: 'integer', description: 'Starting line number (1-indexed). Default: 1.' },
      limit: { type: 'integer', description: 'Maximum number of lines to read.' },
    },
    required: ['path'],
  },
  permission: 'auto',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { path, offset, limit } = input as ReadInput

    if (offset !== undefined && (!Number.isInteger(offset) || offset < 1)) {
      return {
        _tag: 'error',
        error: `read: offset must be an integer >= 1 (1-indexed), got ${offset}`,
      }
    }
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
      return { _tag: 'error', error: `read: limit must be an integer >= 0, got ${limit}` }
    }

    if (isURLPath(path)) {
      if (!ctx.urlRegistry) {
        return {
          _tag: 'error',
          error: `Cannot resolve URL "${path}": no resolver registry available`,
        }
      }
      const res = await resolveURL(ctx.urlRegistry, path, { cwd: ctx.cwd, session: ctx.session })
      if (res._tag === 'error') return { _tag: 'error', error: res.error }
      return { _tag: 'success', output: applyRange(res.content, offset, limit) }
    }

    const fullPath = resolveToolPath(ctx, path)
    if (typeof fullPath !== 'string') return fullPath

    try {
      const info = await stat(fullPath)
      if (info.isDirectory()) {
        const entries = await readdir(fullPath, { withFileTypes: true })
        if (entries.length === 0) {
          return { _tag: 'success', output: `(empty directory) ${path}` }
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))
        const lines = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        return { _tag: 'success', output: lines.join('\n') }
      }

      const content = await readFile(fullPath, 'utf-8')
      const formatted = formatLocalFile(path, content, offset, limit)
      const blocks = scanConflictMarkers(content.split('\n'), 1)
      if (blocks.length === 0) return { _tag: 'success', output: formatted }
      const entries = registerConflicts(ctx.session.id, fullPath, blocks)
      return { _tag: 'success', output: `${formatted}\n${formatConflictFooter(entries)}` }
    } catch (error) {
      const message = errorMessage(error)
      return { _tag: 'error', error: `Failed to read "${path}": ${message}` }
    }
  },
}
