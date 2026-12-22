import type { Message, MessageContent } from '../shared/types/message.js'
import type { ShakeRegionView } from '../shared/types/session-view.js'
import type { ToolResult } from '../shared/types/tool.js'
import { headChars } from '../shared/utils/string.js'
import { estimateTokens, messageTokens } from './token.js'

export type { ShakeRegionView }

const PLACEHOLDER_TOKEN_ESTIMATE = 16

const OPENING_XML = /^<([a-z_-]+)(?:\s+[^>]*)?>$/
const CLOSING_XML = /^<\/([a-z_-]+)>$/

export interface ShakeConfig {
  protectTokens: number
  minSavings: number
  fenceMinTokens: number
  protectedTools: string[]
}

export const DEFAULT_SHAKE_CONFIG: ShakeConfig = {
  protectTokens: 16_000,
  minSavings: 4_000,
  fenceMinTokens: 400,
  protectedTools: [],
}

export type ShakeRegion =
  | {
      kind: 'toolResult'
      id: string
      messageId: string
      messageIndex: number
      partIndex: number
      tokens: number
      originalText: string
      label: string
      toolCallId: string
    }
  | {
      kind: 'block'
      id: string
      messageId: string
      messageIndex: number
      partIndex: number
      start: number
      end: number
      tokens: number
      originalText: string
      label: string
    }

export function scanTextForBlockRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = []
  let inFence = false
  let fenceStart = -1
  let fenceChar = ''
  let fenceLen = 0
  const tagStack: string[] = []
  let xmlStart = -1
  const isCRLF = text.includes('\r\n')

  let lineStart = 0
  for (let i = 0; i <= text.length; i++) {
    if (i !== text.length && text[i] !== '\n') continue
    let line = text.slice(lineStart, i)
    let lineEnd = i
    if (isCRLF && line.endsWith('\r')) {
      line = line.slice(0, -1)
      lineEnd = i - 1
    }
    const trimmedStart = line.trimStart()

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmedStart)
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? ''
      const markerChar = marker[0] ?? ''
      const markerLen = marker.length
      if (!inFence) {
        inFence = true
        fenceStart = lineStart
        fenceChar = markerChar
        fenceLen = markerLen
      } else if (markerChar === fenceChar && markerLen >= fenceLen) {
        inFence = false
        ranges.push({ start: fenceStart, end: lineEnd })
        fenceStart = -1
        fenceChar = ''
        fenceLen = 0
      }
      lineStart = i + 1
      continue
    }

    if (!inFence) {
      if (line.length === trimmedStart.length) {
        const openingMatch = OPENING_XML.exec(trimmedStart)
        if (openingMatch) {
          const tagName = openingMatch[1]
          if (tagName) {
            if (tagStack.length === 0) xmlStart = lineStart
            tagStack.push(tagName)
          }
        } else {
          const closingMatch = CLOSING_XML.exec(trimmedStart)
          if (
            closingMatch &&
            tagStack.length > 0 &&
            tagStack[tagStack.length - 1] === closingMatch[1]
          ) {
            tagStack.pop()
            if (tagStack.length === 0 && xmlStart >= 0) {
              ranges.push({ start: xmlStart, end: lineEnd })
              xmlStart = -1
            }
          }
        }
      }
    }

    lineStart = i + 1
  }

  return mergeRanges(ranges)
}

function mergeRanges(ranges: Array<{ start: number; end: number }>): Array<{
  start: number
  end: number
}> {
  if (ranges.length <= 1) return ranges
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  const kept: Array<{ start: number; end: number }> = []
  let lastEnd = -1
  for (const range of sorted) {
    if (range.start < lastEnd) continue
    kept.push(range)
    lastEnd = range.end
  }
  return kept
}

function toolResultText(output: ToolResult): string {
  if (output._tag === 'success') return output.output
  if (output._tag === 'error') return output.error
  if (output._tag === 'truncated') return output.output
  return ''
}

function suffixTokenSums(messages: Message[]): number[] {
  const n = messages.length
  const accumulatedAfter = new Array<number>(n)
  let acc = 0
  for (let i = n - 1; i >= 0; i--) {
    accumulatedAfter[i] = acc
    const m = messages[i]
    if (m) acc += messageTokens(m)
  }
  return accumulatedAfter
}

export function collectShakeRegions(messages: Message[], config: ShakeConfig): ShakeRegion[] {
  const n = messages.length
  if (n === 0) return []

  const accumulatedAfter = suffixTokenSums(messages)

  const regions: ShakeRegion[] = []

  for (let i = 0; i < n; i++) {
    const msg = messages[i]
    if (!msg) continue
    const afterTokens = accumulatedAfter[i] ?? 0
    const isAfterProtectWindow = afterTokens >= config.protectTokens
    if (!isAfterProtectWindow) continue

    for (let partIndex = 0; partIndex < msg.content.length; partIndex++) {
      const part = msg.content[partIndex]
      if (!part) continue

      if (part._tag === 'tool_result') {
        if ('shakenAt' in part.output && part.output.shakenAt) continue
        if (config.protectedTools.includes(part.tool)) continue
        const text = toolResultText(part.output)
        if (text.length === 0) continue
        const tokens = estimateTokens(text)
        if (tokens < config.fenceMinTokens) continue
        regions.push({
          kind: 'toolResult',
          id: `${msg.id}:toolResult:${partIndex}`,
          messageId: msg.id,
          messageIndex: i,
          partIndex,
          tokens,
          originalText: text,
          label: part.tool,
          toolCallId: part.id,
        })
        continue
      }

      if (part._tag === 'text' || part._tag === 'thinking') {
        for (const range of scanTextForBlockRanges(part.text)) {
          const slice = part.text.slice(range.start, range.end)
          if (slice.length === 0) continue
          const tokens = estimateTokens(slice)
          if (tokens < config.fenceMinTokens) continue
          regions.push({
            kind: 'block',
            id: `${msg.id}:block:${partIndex}:${range.start}`,
            messageId: msg.id,
            messageIndex: i,
            partIndex,
            start: range.start,
            end: range.end,
            tokens,
            originalText: slice,
            label: msg.role,
          })
        }
      }
    }
  }

  let savings = 0
  for (const region of regions) savings += Math.max(0, region.tokens - PLACEHOLDER_TOKEN_ESTIMATE)
  if (savings < config.minSavings) return []

  return regions
}

function placeholderFor(region: ShakeRegion): string {
  if (region.kind === 'toolResult') {
    return `[shaken: ${region.label}, ${region.tokens} tokens]`
  }
  return '[shaken]'
}

export function applyShakeRegions(messages: Message[], regions: ShakeRegion[]): Message[] {
  if (regions.length === 0) return messages

  const byMessage = new Map<string, ShakeRegion[]>()
  for (const region of regions) {
    const list = byMessage.get(region.messageId) ?? []
    list.push(region)
    byMessage.set(region.messageId, list)
  }

  return messages.map((msg) => {
    const msgRegions = byMessage.get(msg.id)
    if (!msgRegions) return msg

    const newContent = structuredClone(msg.content) as MessageContent[]
    const now = Date.now()

    for (const region of msgRegions) {
      if (region.kind !== 'toolResult') continue
      const part = newContent[region.partIndex]
      if (!part) continue
      if (part._tag !== 'tool_result') continue
      const placeholder = placeholderFor(region)
      if (part.output._tag === 'success') {
        part.output = { ...part.output, output: placeholder, shakenAt: now }
      } else if (part.output._tag === 'error') {
        part.output = { ...part.output, error: placeholder, shakenAt: now }
      } else if (part.output._tag === 'truncated') {
        part.output = { ...part.output, output: placeholder, shakenAt: now }
      }
    }

    const blockByPart = new Map<number, Extract<ShakeRegion, { kind: 'block' }>[]>()
    for (const region of msgRegions) {
      if (region.kind !== 'block') continue
      const list = blockByPart.get(region.partIndex) ?? []
      list.push(region)
      blockByPart.set(region.partIndex, list)
    }
    for (const [partIndex, blockRegions] of blockByPart) {
      const part = newContent[partIndex]
      if (!part || (part._tag !== 'text' && part._tag !== 'thinking')) continue
      const sorted = [...blockRegions].sort((a, b) => b.start - a.start)
      let text = part.text
      for (const br of sorted) {
        text = text.slice(0, br.start) + placeholderFor(br) + text.slice(br.end)
      }
      part.text = text
    }

    return { ...msg, content: newContent }
  })
}

export function toRegionViews(
  regions: ShakeRegion[],
  config: ShakeConfig,
  messages: Message[],
): ShakeRegionView[] {
  const accumulatedAfter = suffixTokenSums(messages)

  return regions.map((region) => ({
    id: region.id,
    kind: region.kind,
    messageId: region.messageId,
    messageIndex: region.messageIndex,
    partIndex: region.partIndex,
    tokens: region.tokens,
    label: region.label,
    preview: headChars(region.originalText, 200),
    placeholder:
      region.kind === 'toolResult'
        ? `[shaken: ${region.label}, ${region.tokens} tokens]`
        : '[shaken]',
    isAfterProtectWindow: (accumulatedAfter[region.messageIndex] ?? 0) >= config.protectTokens,
    ...(region.kind === 'toolResult' ? { toolCallId: region.toolCallId } : {}),
  }))
}
