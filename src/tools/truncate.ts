import { headChars, tailChars } from '../shared/utils/string.js'
import type { TruncateOptions, TruncateResult } from './types.js'

export const DEFAULT_TRUNCATE_OPTIONS: TruncateOptions = {
  maxLines: 2000,
  maxChars: 100_000,
  headLines: 50,
  tailLines: 50,
}

export function truncateOutput(
  output: string,
  opts: TruncateOptions = DEFAULT_TRUNCATE_OPTIONS,
): TruncateResult {
  if (output === '') {
    return { output: '', truncated: false, totalLines: 0, totalChars: 0 }
  }

  const lines = output.split('\n')
  const totalLines = lines.length
  const totalChars = output.length

  const needsLineTrunc = totalLines > opts.maxLines
  const needsCharTrunc = totalChars > opts.maxChars

  if (!needsLineTrunc && !needsCharTrunc) {
    return { output, truncated: false, totalLines, totalChars }
  }

  const truncateByChars = (text: string): string => {
    const total = text.length
    const markerFor = (omitted: number): string => `\n[... ${omitted} chars truncated ...]\n`
    let marker = ''
    let keepChars = opts.maxChars
    for (;;) {
      const omitted = total - keepChars
      const next = markerFor(omitted)
      if (next === marker) break
      marker = next
      keepChars = Math.max(0, opts.maxChars - marker.length)
    }
    if (marker.length >= opts.maxChars) {
      return headChars(text, opts.maxChars)
    }
    const headLen = Math.floor(keepChars / 2)
    const tailLen = keepChars - headLen
    return headChars(text, headLen) + marker + tailChars(text, tailLen)
  }

  if (needsLineTrunc) {
    const head = lines.slice(0, opts.headLines)
    const tailStart = totalLines - opts.tailLines
    const tail = tailStart > opts.headLines ? lines.slice(tailStart) : []
    const omitted = totalLines - head.length - tail.length
    if (omitted === 0) {
      if (needsCharTrunc) {
        return { output: truncateByChars(output), truncated: true, totalLines, totalChars }
      }
      return { output, truncated: false, totalLines, totalChars }
    }
    const marker = `[... ${omitted} lines truncated ...]`
    const result = [...head, marker, ...tail].join('\n')
    if (result.length > opts.maxChars) {
      return { output: truncateByChars(result), truncated: true, totalLines, totalChars }
    }
    return { output: result, truncated: true, totalLines, totalChars }
  }

  return { output: truncateByChars(output), truncated: true, totalLines, totalChars }
}
