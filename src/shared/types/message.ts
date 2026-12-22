import type { SessionMode } from '../permissions.js'
import type { LLMSegment } from './agent.js'
import type { MessageRole } from './base.js'
import type { ToolResult } from './tool.js'

type MessageContent =
  | { _tag: 'text'; text: string }
  | { _tag: 'tool_call'; id: string; tool: string; input: unknown }
  | { _tag: 'tool_result'; id: string; tool: string; output: ToolResult }
  | { _tag: 'thinking'; text: string }
  | { _tag: 'steering'; text: string }
  | { _tag: 'image'; mediaType: string; data: string }

type Message = {
  id: string
  sessionId: string
  role: MessageRole
  content: MessageContent[]
  tokenCount: number
  createdAt: number
}

type LastRun = {
  status: 'running' | 'completed' | 'paused' | 'aborted' | 'error' | 'interrupted'
  agentName?: string
  provider?: string
  model?: string
  startedAt: number
}

type SessionMetadata = {
  mainThreadId?: string
  squashCount?: number
  fileSnapshots?: string[]
  workflowName?: string
  segments?: LLMSegment[]
  lastRun?: LastRun
  unfinishedSinceEntryId?: string
  unfinishedUntilEntryId?: string
  lastOpenedAt?: number
  lastRecap?: { anchorId: string; text: string; createdAt: number }
  permissionMode?: 'auto' | 'default'
  sessionMode?: SessionMode
  plan?: string
  pendingSubagentNotices?: string[]
  loadedTools?: string[]
  alwaysAllow?: string[]
  trashSeenAt?: number
  purgePendingAt?: number
  budgetPauseReason?: string
  advisorContinue?: {
    userMessageId: string
    severity: 'concern' | 'blocker'
    at: number
  }
}

type Session = {
  id: string
  title: string
  parentId: string | null
  projectId: string | null
  branchPoint: number | null
  metadata: SessionMetadata
  agentType: string | null
  worktreePath: string | null
  source: 'web' | 'cli' | null
  deletedAt: number | null
  createdAt: number
  updatedAt: number
}

export type { LastRun, Message, MessageContent, Session, SessionMetadata }
