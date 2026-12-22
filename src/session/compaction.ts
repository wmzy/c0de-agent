import type { DB } from '../db/client.js'
import { generateId } from '../shared/index.js'
import type { Message, MessageContent } from '../shared/types/message.js'
import { headChars, tailChars } from '../shared/utils/string.js'
import { archiveOriginalEntries } from './archive.js'
import {
  deleteEntriesByIds,
  getEntries,
  getMessages,
  insertEntry,
  summaryEntryTimestamp,
} from './message.js'
import { upsertFileSnapshot } from './snapshot.js'
import { estimateTokens, messageTokens } from './token.js'
import type { CompactionConfig, CompactionResult, HotFile, Summarizer } from './types.js'

function findSafeCutPoint(messages: Message[], preferredCut: number): number {
  const upper = Math.min(preferredCut, messages.length)
  for (let i = upper; i >= 0; i--) {
    const msg = messages[i]
    if (msg && msg.role === 'user') return i
  }
  return 0
}

function extractHotFiles(messages: Message[]): HotFile[] {
  const accessCount = new Map<string, number>()
  const callPath = new Map<string, string>()
  const latestContent = new Map<string, string>()

  for (const msg of messages) {
    for (const part of msg.content) {
      if (part._tag === 'tool_call' && part.tool === 'read') {
        const input = part.input as { path?: string }
        if (input?.path) {
          accessCount.set(input.path, (accessCount.get(input.path) ?? 0) + 1)
          callPath.set(part.id, input.path)
        }
      }
      if (part._tag === 'tool_result' && part.tool === 'read') {
        if (part.output._tag === 'success') {
          const path = callPath.get(part.id)
          if (path) latestContent.set(path, part.output.output)
        }
      }
    }
  }

  const hot: HotFile[] = []
  for (const [path, count] of accessCount) {
    if (count >= 2) {
      const content = latestContent.get(path)
      if (content) {
        hot.push({ path, content, tokenCount: estimateTokens(content), accessCount: count })
      }
    }
  }
  return hot.sort((a, b) => b.accessCount - a.accessCount).slice(0, 10)
}

export const TOOL_OUTPUT_MAX_CHARS = 2000

const USER_MESSAGE_EXCERPT_MAX_CHARS = 500
const USER_MESSAGES_TOTAL_MAX_CHARS = 4000

const TOOL_OUTPUT_MARKER = '[truncated]'

export function truncateToolOutput(s: string): string {
  if (s.length <= TOOL_OUTPUT_MAX_CHARS) return s
  const budget = TOOL_OUTPUT_MAX_CHARS - TOOL_OUTPUT_MARKER.length
  const head = Math.floor(budget * 0.6)
  const tail = budget - head
  return `${headChars(s, head)}${TOOL_OUTPUT_MARKER}${tailChars(s, tail)}`
}

export function serializePart(p: MessageContent): string {
  if (p._tag === 'text' || p._tag === 'thinking') return p.text
  if (p._tag === 'tool_call') {
    const input = truncateToolOutput(JSON.stringify(p.input))
    return JSON.stringify({ _tag: p._tag, id: p.id, tool: p.tool, input })
  }
  if (p._tag === 'tool_result') {
    const output = truncateToolOutput(JSON.stringify(p.output))
    return JSON.stringify({ _tag: p._tag, id: p.id, tool: p.tool, output })
  }
  return JSON.stringify(p)
}

function buildCompactionPrompt(messages: Message[], previousSummary?: string): string {
  const history = messages
    .map((m) => `[${m.role}] ${m.content.map((p) => serializePart(p)).join(' ')}`)
    .join('\n')

  const sections = `## Agenda
逐条列出对话中出现的议题/任务，按处理顺序排列。每条格式：
- **[议题标题]** — ✅已解决 / ⏳进行中 / 🔒阻塞 / 📋待办
  - ✅/🔒 → 一行：最终结论或卡点
  - ⏳/📋 → 完整保留：目标、约束、已尝试方向、相关文件路径、关键决策、待确认问题

## Goal
用户此次会话的总体目标（若 Agenda 已涵盖，写"见 Agenda"）

## Constraints & Preferences
用户约束、偏好、规范要求（或"(none)"）

## Key Decisions
做出的关键决策及原因

## Critical Context
必须记住的技术事实（文件路径、变量名、命令、错误信息、未解决问题）

## Modified Files
修改过的文件路径及变更摘要

## Relevant Files
对任务重要的文件/目录路径及原因`

  const header = previousSummary
    ? `更新以下已有【议题驱动】摘要。重点：
- 已解决的议题：状态更新为✅并压缩为一行结论；
- 新增议题：补入 Agenda 并完整保留其描述与约束；
- 尚未解决的议题：保持其原有描述与约束不变，只叠加本轮新进展。

<previous-summary>
${previousSummary}
</previous-summary>`
    : `将以下对话历史压缩为一份【议题驱动】的结构化摘要。
核心原则——非对称保留：已解决的议题只留一行结论；尚未解决/待办的议题
必须完整保留其描述、约束、已尝试方向、相关文件与待确认问题，它们是后续
工作的蓝图，绝不可被稀释。`

  return `${header}

${sections}

---
对话历史：
${history}`
}

function appendUserMessageExcerpts(summary: string, messages: Message[]): string {
  const excerpts: string[] = []
  let total = 0
  for (const m of messages) {
    if (m.role !== 'user') continue
    const text = m.content
      .filter((p): p is Extract<MessageContent, { _tag: 'text' }> => p._tag === 'text')
      .map((p) => p.text)
      .join('\n')
      .trim()
    if (!text) continue
    const clipped =
      text.length > USER_MESSAGE_EXCERPT_MAX_CHARS
        ? text.slice(0, USER_MESSAGE_EXCERPT_MAX_CHARS)
        : text
    if (total + clipped.length > USER_MESSAGES_TOTAL_MAX_CHARS) break
    excerpts.push(clipped)
    total += clipped.length
  }
  if (excerpts.length === 0) return summary
  const body = excerpts.map((t, i) => `${i + 1}. ${t}`).join('\n')
  return `${summary}\n\n## Original User Messages\n${body}`
}

function findKeepRecentStart(messages: Message[], keepRecentTokens: number): number {
  if (messages.length === 0) return 0
  let used = 0
  let start = messages.length
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m) continue
    const tc = messageTokens(m)
    if (used + tc > keepRecentTokens) break
    used += tc
    start = i
  }
  return Math.min(start, messages.length - 1)
}

async function findPreviousSummary(handle: DB, sessionId: string): Promise<string | undefined> {
  const entries = await getEntries(handle, sessionId)
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (entry && '_tag' in entry && entry._tag === 'compaction') {
      return entry.summary
    }
  }
  return undefined
}

type RewriteSummaryOptions = {
  entryId: string
  summary: string
  tag: 'compaction' | 'squash'
  archiveOriginal?: boolean
  preserveSnapshots?: boolean
  firstKept?: Message
}

async function rewriteWithSummary(
  handle: DB,
  sessionId: string,
  messages: Message[],
  opts: RewriteSummaryOptions,
): Promise<{ archiveId: string; fileSnapshotIds: string[] }> {
  const { entryId, summary, tag, firstKept } = opts
  return handle.db.transaction(async (tx) => {
    const txHandle: DB = { db: tx, close: handle.close }

    const archiveId =
      (opts.archiveOriginal ?? true)
        ? await archiveOriginalEntries(txHandle, sessionId, messages, tag, summary, entryId)
        : generateId()

    const fileSnapshotIds: string[] = []
    if (opts.preserveSnapshots !== false) {
      const hotFiles = extractHotFiles(messages)
      for (const file of hotFiles) {
        const id = await upsertFileSnapshot(txHandle, sessionId, file.path, file.content)
        fileSnapshotIds.push(id)
      }
    }

    await deleteEntriesByIds(
      txHandle,
      messages.map((m) => m.id),
    )

    const originalIds = messages.map((m) => m.id)
    await insertEntry(txHandle, {
      id: entryId,
      sessionId,
      tag,
      content:
        tag === 'compaction'
          ? { summary, originalEntryIds: originalIds, archiveId }
          : { summary, squashedEntryIds: originalIds, archiveId },
      tokenCount: estimateTokens(summary),
      createdAt: summaryEntryTimestamp(messages[0], firstKept),
    })

    return { archiveId, fileSnapshotIds }
  })
}

async function compactSession(
  handle: DB,
  sessionId: string,
  summarizer: Summarizer,
  config?: Partial<CompactionConfig>,
): Promise<CompactionResult> {
  const messages = await getMessages(handle, sessionId)
  const keepRecentTokens = config?.keepRecentTokens ?? 4000

  if (messages.length === 0) {
    return { compacted: false, reason: 'too_few_messages' }
  }

  const keepStart = findKeepRecentStart(messages, keepRecentTokens)
  const cutPoint = findSafeCutPoint(messages, keepStart)
  const compactMessages = messages.slice(0, cutPoint)
  const keepMessages = messages.slice(cutPoint)

  if (compactMessages.length === 0) {
    return { compacted: false, reason: 'nothing_to_compact' }
  }

  const previousSummary = await findPreviousSummary(handle, sessionId)

  const prompt = buildCompactionPrompt(compactMessages, previousSummary)
  const rawSummary = await summarizer(prompt)
  const summary = appendUserMessageExcerpts(rawSummary, compactMessages)

  const compactionEntryId = generateId()

  const { archiveId, fileSnapshotIds } = await rewriteWithSummary(
    handle,
    sessionId,
    compactMessages,
    {
      entryId: compactionEntryId,
      summary,
      tag: 'compaction',
      preserveSnapshots: config?.preserveSnapshots,
      firstKept: keepMessages[0],
    },
  )

  return {
    compacted: true,
    summary,
    archiveId,
    fileSnapshots: fileSnapshotIds,
    compactedCount: compactMessages.length,
    keptCount: keepMessages.length,
  }
}

export {
  appendUserMessageExcerpts,
  buildCompactionPrompt,
  compactSession,
  extractHotFiles,
  findSafeCutPoint,
  rewriteWithSummary,
}
