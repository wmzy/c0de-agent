import { readdir, readFile, stat } from 'node:fs/promises'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'
import { computeHash } from '../hashline/index.js'
import { isURLPath, resolveURL } from '../resolver.js'
import type { ReadInput } from '../types.js'
import { formatConflictFooter, registerConflicts, scanConflictMarkers } from './conflict.js'
import { resolveToolPath } from './paths.js'

const DEFAULT_READ_LIMIT = 2000

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

function detectImageMime(path: string, buffer: Buffer): string | null {
  const lower = path.toLowerCase()
  for (const [ext, mime] of Object.entries(IMAGE_TYPES)) {
    if (lower.endsWith(ext)) return mime
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png'
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif'
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

type LineRange = { start: number; end?: number }

function parseOffsetRanges(
  offset: number | string | undefined,
): { ranges: LineRange[]; multi: boolean } | { error: string } {
  if (offset === undefined) return { ranges: [{ start: 1 }], multi: false }
  if (typeof offset === 'number') {
    if (!Number.isInteger(offset) || offset < 1) {
      return { error: `read: offset must be an integer >= 1 (1-indexed), got ${offset}` }
    }
    return { ranges: [{ start: offset }], multi: false }
  }
  const parts = offset
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  if (parts.length === 0) {
    return {
      error: `read: invalid offset "${offset}" (expected N or N-M ranges separated by commas)`,
    }
  }
  const ranges: LineRange[] = []
  for (const part of parts) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part)
    if (!match) {
      return {
        error: `read: invalid offset segment "${part}" (expected N or N-M ranges separated by commas)`,
      }
    }
    const start = Number(match[1])
    const end = match[2] !== undefined ? Number(match[2]) : undefined
    if (!Number.isInteger(start) || start < 1) {
      return { error: `read: offset must be >= 1 (1-indexed), got ${part}` }
    }
    if (end !== undefined && (!Number.isInteger(end) || end < start)) {
      return { error: `read: invalid range "${part}" (end must be >= start)` }
    }
    ranges.push({ start, ...(end !== undefined ? { end } : {}) })
  }
  return { ranges, multi: ranges.length > 1 || !/^\d+$/.test(parts[0] ?? '') }
}

function splitContentLines(content: string): string[] {
  const lines = content.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

function selectLines(
  lines: string[],
  offset: number | string | undefined,
  limit: number | undefined,
): { selected: Array<{ lineNo: number; text: string }>; hint: string | null } | { error: string } {
  const parsed = parseOffsetRanges(offset)
  if ('error' in parsed) return parsed
  const total = lines.length
  const effectiveLimit = limit === undefined ? DEFAULT_READ_LIMIT : limit
  const selected: Array<{ lineNo: number; text: string }> = []
  const pushLine = (lineNo: number): void => {
    selected.push({ lineNo, text: lines[lineNo - 1] ?? '' })
  }

  if (!parsed.multi) {
    const start = parsed.ranges[0]?.start ?? 1
    if (start > total) {
      return {
        selected,
        hint: `[line ${start} is beyond end of file (${total} lines)]`,
      }
    }
    const maxCount = effectiveLimit === 0 ? Number.POSITIVE_INFINITY : effectiveLimit
    const end = Math.min(total, start + maxCount - 1)
    for (let lineNo = start; lineNo <= end; lineNo++) pushLine(lineNo)
    const hint =
      end < total ? `[line ${start}-${end} of ${total}; use offset=${end + 1} to read more]` : null
    return { selected, hint }
  }

  const budget = effectiveLimit === 0 ? Number.POSITIVE_INFINITY : effectiveLimit
  for (const range of parsed.ranges) {
    const rangeEnd = Math.min(range.end ?? range.start, total)
    if (range.start > total) continue
    for (let lineNo = range.start; lineNo <= rangeEnd; lineNo++) {
      if (selected.length >= budget) break
      pushLine(lineNo)
    }
    if (selected.length >= budget) break
  }
  return { selected, hint: null }
}

function applyRange(content: string, offset?: number | string, limit?: number): string {
  if (offset === undefined && limit === undefined) return content
  const lines = splitContentLines(content)
  const selected = selectLines(lines, offset, limit)
  if ('error' in selected) return content
  return selected.selected.map((s) => s.text).join('\n')
}

function formatLocalFile(
  path: string,
  content: string,
  offset: number | string | undefined,
  limit: number | undefined,
): { output: string } | { error: string } {
  const lines = splitContentLines(content)
  const selected = selectLines(lines, offset, limit)
  if ('error' in selected) return { error: selected.error }
  const body = selected.selected.map((s) => `${s.lineNo}:${s.text}`)
  const parts = [`[${path}#${computeHash(content)}]`, ...body]
  if (selected.hint) parts.push(selected.hint)
  return { output: parts.join('\n') }
}

function parseJsonPath(query: string): Array<string | number> | null {
  let rest = query.trim()
  if (rest.startsWith('$')) rest = rest.slice(1)
  if (rest.startsWith('.')) rest = rest.slice(1)
  if (rest.length === 0) return []
  const tokens: Array<string | number> = []
  let i = 0
  while (i < rest.length) {
    if (rest[i] === '.') {
      i++
      continue
    }
    if (rest[i] === '[') {
      const end = rest.indexOf(']', i)
      if (end < 0) return null
      const raw = rest.slice(i + 1, end).trim()
      if (!/^\d+$/.test(raw)) return null
      tokens.push(Number(raw))
      i = end + 1
      continue
    }
    let j = i
    while (j < rest.length && rest[j] !== '.' && rest[j] !== '[') j++
    const key = rest.slice(i, j)
    if (key.length === 0) return null
    tokens.push(key)
    i = j
  }
  return tokens
}

function queryJson(
  value: unknown,
  tokens: Array<string | number>,
): { found: boolean; value: unknown } {
  let current: unknown = value
  for (const token of tokens) {
    if (typeof token === 'number') {
      if (!Array.isArray(current) || token >= current.length)
        return { found: false, value: undefined }
      current = current[token]
      continue
    }
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return { found: false, value: undefined }
    }
    const record = current as Record<string, unknown>
    if (!Object.hasOwn(record, token)) return { found: false, value: undefined }
    current = record[token]
  }
  return { found: true, value: current }
}

export const readTool: ToolDef = {
  name: 'read',
  description:
    'Read file content, or list a directory (entries with trailing `/` on subdirectories). File reads emit a `[path#short-hash]` header followed by 1-based numbered lines (`N:content`); the hash anchors hashline `edit` patches. Default limit is 2000 lines with a continuation hint `[line X-Y of N; use offset=...]`; limit 0 reads the full file. `offset` accepts a 1-based line number or comma-separated ranges like "1,50-60". `query` runs a simple JSON path (e.g. "a.b[0].c") against .json files. Image files return image content; binary files (NUL bytes) return a notice. Supports internal URL schemes: skill://name, conflict://N (merge conflict block views), agent://<id>/<json-path> (sub-agent output), proc://<jobId> (background jobs), issue://N and pr://N (GitHub via gh CLI; pr://N/diff for the patch); URL reads return plain content without numbering. Files with unresolved merge conflict markers get a `[conflict]` footer with conflict://<id> handles for inspecting and resolving each block.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (relative to cwd or absolute).' },
      offset: {
        anyOf: [{ type: 'integer' }, { type: 'string' }],
        description: '1-indexed line number, or comma-separated ranges like "1,50-60". Default: 1.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of lines to return (default 2000; 0 means the whole file).',
      },
      query: {
        type: 'string',
        description: 'Simple JSON path query for .json files (e.g. "a.b[0].c").',
      },
    },
    required: ['path'],
  },
  permission: 'auto',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { path, offset, limit, query } = input as ReadInput

    if (typeof offset === 'string') {
      const parsed = parseOffsetRanges(offset)
      if ('error' in parsed) return { _tag: 'error', error: parsed.error }
    } else if (offset !== undefined && (!Number.isInteger(offset) || offset < 1)) {
      return {
        _tag: 'error',
        error: `read: offset must be an integer >= 1 (1-indexed), got ${offset}`,
      }
    }
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
      return { _tag: 'error', error: `read: limit must be an integer >= 0, got ${limit}` }
    }
    if (query !== undefined && (typeof query !== 'string' || query.trim().length === 0)) {
      return { _tag: 'error', error: 'read: query must be a non-empty JSON path string' }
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

      const buffer = await readFile(fullPath)
      const imageMime = detectImageMime(fullPath, buffer)
      if (imageMime) {
        return {
          _tag: 'success',
          output: `[${path}] image (${imageMime}, ${buffer.length} bytes)`,
          images: [{ mediaType: imageMime, data: buffer.toString('base64') }],
        }
      }
      if (buffer.includes(0)) {
        return {
          _tag: 'success',
          output: `[${path}] binary file (${buffer.length} bytes, NUL byte detected) — content not shown`,
          metadata: { binary: true, bytes: buffer.length },
        }
      }

      const content = buffer.toString('utf-8')
      if (query !== undefined) {
        let parsed: unknown
        try {
          parsed = JSON.parse(content)
        } catch (err) {
          return matterError(`read: invalid JSON in "${path}": ${errorMessage(err)}`)
        }
        const tokens = parseJsonPath(query)
        if (!tokens) {
          return matterError(`read: invalid JSON query "${query}"`)
        }
        const found = queryJson(parsed, tokens)
        if (!found.found) {
          return matterError(`read: JSON query "${query}" did not match any value in "${path}"`)
        }
        return {
          _tag: 'success',
          output: `[${path}#${computeHash(content)}]\n${JSON.stringify(found.value, null, 2)}`,
        }
      }

      const formatted = formatLocalFile(path, content, offset, limit)
      if ('error' in formatted) return { _tag: 'error', error: formatted.error }
      const blocks = scanConflictMarkers(content.split('\n'), 1)
      if (blocks.length === 0) return { _tag: 'success', output: formatted.output }
      const entries = registerConflicts(ctx.session.id, fullPath, blocks)
      return {
        _tag: 'success',
        output: `${formatted.output}\n${formatConflictFooter(entries)}`,
      }
    } catch (error) {
      const message = errorMessage(error)
      return { _tag: 'error', error: `Failed to read "${path}": ${message}` }
    }
  },
}

function matterError(error: string): ToolResult {
  return { _tag: 'error', error }
}

export { DEFAULT_READ_LIMIT, parseJsonPath }
