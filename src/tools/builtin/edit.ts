import { readFile, writeFile } from 'node:fs/promises'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'
import { type ApplyResult, applyPatch, type PatchHunk, parsePatch } from '../hashline/index.js'
import type { EditInput } from '../types.js'
import { resolveToolPath } from './paths.js'

export const editTool: ToolDef = {
  name: 'edit',
  description:
    'Edit a file. Two modes: (1) diff — provide oldText+newText for fuzzy search-and-replace; (2) hashline — provide `patch`, a content-hash-anchored patch that fails safely if the file changed since the patch was generated.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (relative to cwd or absolute).' },
      oldText: {
        type: 'string',
        description: 'diff mode: text to find in the file (fuzzy whitespace matching).',
      },
      newText: { type: 'string', description: 'diff mode: replacement text.' },
      patch: {
        type: 'string',
        description:
          'hashline mode: paste the `[path#hash]` header from read/grep output followed by edit ops, e.g. `[path#hash]\\nSWAP start-end\\nnew content\\n---`. The hash anchors against the file content at read time; a stale hash is rejected.',
      },
    },
    required: ['path'],
  },
  permission: 'ask',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const raw = input as EditInput
    const path = raw.path
    const fullPath = resolveToolPath(ctx, path)
    if (typeof fullPath !== 'string') return fullPath

    try {
      if ('patch' in raw && typeof raw.patch === 'string') {
        const patches = parsePatch(raw.patch)
        if (patches.length === 0) {
          return { _tag: 'error', error: `hashline: empty patch for "${path}"` }
        }
        for (const p of patches) {
          const headerPath = resolveToolPath(ctx, p.path)
          if (typeof headerPath !== 'string') return headerPath
          if (headerPath !== fullPath) {
            return {
              _tag: 'error',
              error: `hashline: patch header path "${p.path}" does not match path "${path}"`,
            }
          }
        }

        let current = await readFile(fullPath, 'utf-8')
        const hunks: PatchHunk[] = []
        let delta = 0
        for (const p of patches) {
          let blockDelta = 0
          const r: ApplyResult = applyPatch(current, p, (hunk) => {
            hunks.push({ ...hunk, start: hunk.start + delta, end: hunk.end + delta })
            blockDelta += hunk.removed.length - hunk.added.length
          })
          if (r._tag !== 'success') {
            return { _tag: 'error', error: formatHashlineError(path, r) }
          }
          current = r.content
          delta += blockDelta
        }
        await writeFile(fullPath, current, 'utf-8')
        return {
          _tag: 'success',
          output: `Edited "${path}" via hashline patch (${patches.length} block(s))`,
          metadata: { hunks },
        }
      }

      if (!('oldText' in raw) || !('newText' in raw)) {
        return {
          _tag: 'error',
          error: `edit: provide either 'patch' (hashline) or 'oldText'+'newText' (diff) for "${path}"`,
        }
      }
      const oldText = raw.oldText
      const newText = raw.newText

      const content = await readFile(fullPath, 'utf-8')

      const normalize = (s: string): string => s.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ')

      const normalizedContent = normalize(content)
      const normalizedOld = normalize(oldText)

      if (normalizedOld.length === 0) {
        return { _tag: 'error', error: `edit: oldText must not be empty for "${path}"` }
      }

      const matches: number[] = []
      let searchFrom = 0
      while (true) {
        const idx = normalizedContent.indexOf(normalizedOld, searchFrom)
        if (idx === -1) break
        matches.push(idx)
        searchFrom = idx + normalizedOld.length
      }

      if (matches.length === 0) {
        return { _tag: 'error', error: `oldText not found in "${path}"` }
      }
      if (matches.length > 1) {
        return {
          _tag: 'error',
          error: `oldText matches ${matches.length} times in "${path}" — multiple matches found, provide more context to disambiguate`,
        }
      }

      const matchIdx = matches[0] ?? 0
      const prefix = normalizedContent.slice(0, matchIdx)
      const charCount = prefix.length

      const mapping = buildPositionMapping(content, normalizedContent)

      const origStart = mapping.get(charCount) ?? charCount
      const origEnd =
        mapping.get(charCount + normalizedOld.length) ?? charCount + normalizedOld.length

      const newContent = (() => {
        let start = origStart
        if (start > 0 && content[start - 1] === '\r' && content[start] === '\n') start--
        let end = origEnd
        if (end < content.length && content[end - 1] === '\r' && content[end] === '\n') end--
        const replacement = content.includes('\r\n')
          ? newText.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
          : newText.replace(/\r\n/g, '\n')
        return content.slice(0, start) + replacement + content.slice(end)
      })()
      await writeFile(fullPath, newContent, 'utf-8')
      return {
        _tag: 'success',
        output: `Edited "${path}": replaced ${origEnd - origStart} chars with ${newText.length} chars`,
      }
    } catch (error) {
      const message = errorMessage(error)
      return { _tag: 'error', error: `Failed to edit "${path}": ${message}` }
    }
  },
}

function formatHashlineError(
  path: string,
  result: Exclude<ApplyResult, { _tag: 'success' }>,
): string {
  if (result._tag === 'hash_mismatch') {
    return `"${path}": hashline hash mismatch — the file changed since this patch was generated (expected ${result.expected}, actual ${result.actual}). Re-read the file and regenerate the patch with the current hash.`
  }
  const op = result.operation
  const range = 'start' in op ? `${op.start}${op.end !== op.start ? `-${op.end}` : ''}` : ''
  return `"${path}": hashline line range ${range} out of bounds for ${op._tag} operation.`
}

function buildPositionMapping(original: string, normalized: string): Map<number, number> {
  const map = new Map<number, number>()
  let origIdx = 0
  let normIdx = 0

  while (origIdx < original.length && normIdx < normalized.length) {
    map.set(normIdx, origIdx)
    const origChar = original[origIdx]
    const normChar = normalized[normIdx]

    if (origChar === normChar) {
      origIdx++
      normIdx++
      continue
    }
    if (origChar === '\r') {
      origIdx++
      continue
    }
    if (normChar === ' ' && (origChar === ' ' || origChar === '\t')) {
      while (
        origIdx < original.length &&
        (original[origIdx] === ' ' || original[origIdx] === '\t')
      ) {
        origIdx++
      }
      normIdx++
      continue
    }
    if (origChar === ' ' || origChar === '\t') {
      origIdx++
      continue
    }
    origIdx++
    normIdx++
  }
  map.set(normIdx, origIdx)
  return map
}
