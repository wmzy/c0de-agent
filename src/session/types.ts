import type { MessageRole } from '../shared/types/base.js'
import type { ChatMessage } from '../shared/types/llm.js'
import type { Message, MessageContent, Session, SessionMetadata } from '../shared/types/message.js'
import type {
  BranchSummaryEntry,
  CompactionArchive,
  CompactionEntry,
  SessionEntry,
  SessionTreeNode,
  SessionUsage,
  SquashEntry,
  SteeringEntry,
} from '../shared/types/session-view.js'

export type { MessageRole } from '../shared/types/base.js'
export type { ChatMessage, Message, MessageContent, Session, SessionMetadata }

type MessageInput = {
  role: MessageRole
  content: MessageContent[]
  tokenCount?: number
}

type HotFile = {
  path: string
  content: string
  tokenCount: number
  accessCount: number
}

type CompactionConfig = {
  keepRecentTokens: number
  preserveSnapshots: boolean
}

type CompactionResult =
  | {
      compacted: true
      summary: string
      archiveId: string
      fileSnapshots: string[]
      compactedCount: number
      keptCount: number
    }
  | {
      compacted: false
      reason: 'too_few_messages' | 'nothing_to_compact'
    }

type SquashConfig = {
  keepRecent: number
  preserveFileSnapshots: boolean
  archiveOriginal: boolean
}

type Summarizer = (prompt: string) => Promise<string>

type ArchiveRef = {
  type: 'archive' | 'squash'
  id: string
}

type FileSnapshot = {
  id: string
  sessionId: string
  filePath: string
  content: string
  contentHash: string
  tokenCount: number
  version: number
  mtimeMs?: number
  createdAt: number
}

export type {
  ArchiveRef,
  BranchSummaryEntry,
  CompactionArchive,
  CompactionConfig,
  CompactionEntry,
  CompactionResult,
  FileSnapshot,
  HotFile,
  MessageInput,
  SessionEntry,
  SessionTreeNode,
  SessionUsage,
  SquashConfig,
  SquashEntry,
  SteeringEntry,
  Summarizer,
}
