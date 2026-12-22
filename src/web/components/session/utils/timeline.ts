import type { LLMCall, LLMSegment } from '@shared/types/agent.js'
import type { Message, MessageContent } from '@shared/types/message.js'

export type TimelineRow =
  | { kind: 'message'; message: Message; ts: number; latency?: number; unfinished?: boolean }
  | { kind: 'call'; call: LLMCall; segment: LLMSegment; ts: number }
  | { kind: 'segment'; segment: LLMSegment; ts: number }

export type UnfinishedRange = { sinceId: string; untilId: string }

const ORDER: Record<TimelineRow['kind'], number> = { segment: 0, call: 1, message: 2 }

export function buildTimeline(
  messages: Message[],
  segments: LLMSegment[],
  unfinished?: UnfinishedRange | null,
): TimelineRow[] {
  const rows: TimelineRow[] = []
  let sinceIdx = -1
  let untilIdx = -1
  if (unfinished) {
    sinceIdx = messages.findIndex((m) => m.id === unfinished.sinceId)
    untilIdx = messages.findIndex((m) => m.id === unfinished.untilId)
    if (sinceIdx < 0 || untilIdx <= sinceIdx) {
      sinceIdx = -1
      untilIdx = -1
    }
  }
  messages.forEach((message, i) => {
    const unfinishedFlag = i > sinceIdx && i <= untilIdx
    rows.push({ kind: 'message', message, ts: message.createdAt, unfinished: unfinishedFlag })
  })
  for (const segment of segments) {
    rows.push({ kind: 'segment', segment, ts: segment.startedAt })
    for (const call of segment.calls) {
      rows.push({ kind: 'call', call, segment, ts: call.timestamp })
    }
  }
  rows.sort((a, b) => a.ts - b.ts || ORDER[a.kind] - ORDER[b.kind])

  const allCalls = segments.flatMap((s) =>
    s.calls.map((c) => ({ call: c, segStartedAt: s.startedAt })),
  )
  let callIdx = 0
  const consumed = new Set<string>()
  for (const row of rows) {
    if (row.kind !== 'message') continue
    if (row.message.role !== 'assistant') continue
    let best: { call: LLMCall; segStartedAt: number } | null = null
    while (callIdx < allCalls.length) {
      const candidate = allCalls[callIdx]
      if (!candidate || candidate.call.timestamp > row.ts) break
      if (!consumed.has(candidate.call.id)) {
        best = candidate
      }
      callIdx++
    }
    if (best && !consumed.has(best.call.id)) {
      consumed.add(best.call.id)
      row.latency = best.call.latency.total
    }
  }
  return rows
}

export type SegmentGroup = {
  segment: LLMSegment
  messages: { message: Message; latency?: number; unfinished?: boolean }[]
  isFirst: boolean
}

export function groupBySegment(rows: TimelineRow[]): SegmentGroup[] {
  const groups: SegmentGroup[] = []
  let current: SegmentGroup | null = null

  for (const row of rows) {
    if (row.kind === 'segment') {
      if (current) groups.push(current)
      current = { segment: row.segment, messages: [], isFirst: groups.length === 0 }
    } else if (row.kind === 'message') {
      if (!current) {
        current = {
          segment: {
            id: '__implicit__',
            fingerprint: '',
            provider: '',
            model: '',
            systemPrompt: '',
            tools: [],
            startedAt: row.ts,
            trigger: 'initial',
            calls: [],
          },
          messages: [],
          isFirst: true,
        }
      }
      current.messages.push({
        message: row.message,
        latency: row.latency,
        unfinished: row.unfinished,
      })
    }
  }
  if (current) groups.push(current)
  return groups
}

export function isEmptyMessage(message: Message): boolean {
  return message.content.length === 0
}

export function userMessageText(message: Message): string {
  const text = message.content
    .filter(
      (p): p is Extract<MessageContent, { _tag: 'text' | 'steering' }> =>
        p._tag === 'text' || p._tag === 'steering',
    )
    .map((p) => p.text)
    .join('\n')
    .trim()
  if (text) return text
  return message.content.some((p) => p._tag === 'image') ? '(图片)' : ''
}
