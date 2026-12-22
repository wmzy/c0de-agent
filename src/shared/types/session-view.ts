import type { Message, Session } from './message.js'
import type { UsageTotals } from './usage.js'

type CompactionEntry = {
  _tag: 'compaction'
  id: string
  sessionId: string
  summary: string
  originalEntryIds: string[]
  archiveId: string
  tokenCount: number
  createdAt: number
}

type SquashEntry = {
  _tag: 'squash'
  id: string
  sessionId: string
  summary: string
  squashedEntryIds: string[]
  archiveId: string
  tokenCount: number
  createdAt: number
}

type BranchSummaryEntry = {
  _tag: 'branch_summary'
  id: string
  sessionId: string
  summary: string
  sourceSessionId: string
  createdAt: number
}

type SteeringEntry = {
  _tag: 'steering'
  id: string
  sessionId: string
  content: string
  createdAt: number
}

type SessionEntry = Message | CompactionEntry | SquashEntry | BranchSummaryEntry | SteeringEntry

type SessionUsage = UsageTotals

type SessionTreeNode = {
  session: Session
  children: SessionTreeNode[]
  usage: SessionUsage
}

type CompactionArchive = {
  id: string
  sessionId: string
  compactionId: string
  archiveType: 'compaction' | 'squash' | 'shake' | 'clear'
  originalEntries: SessionEntry[]
  summary: string
  tokenCount: number
  searchableText: string
  createdAt: number
}

type ShakeRegionView = {
  id: string
  kind: 'toolResult' | 'block'
  messageId: string
  messageIndex: number
  partIndex: number
  tokens: number
  label: string
  preview: string
  placeholder: string
  isAfterProtectWindow: boolean
  toolCallId?: string
}

export type {
  BranchSummaryEntry,
  CompactionArchive,
  CompactionEntry,
  SessionEntry,
  SessionTreeNode,
  SessionUsage,
  ShakeRegionView,
  SquashEntry,
  SteeringEntry,
}
