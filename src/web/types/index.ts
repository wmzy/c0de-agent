import type { AgentEvent, LLMCall, LLMSegment, SegmentTrigger } from '@shared/types/agent.js'
import type { Config } from '@shared/types/config.js'
import type { GitStatusCode } from '@shared/types/git.js'
import type { Message, Session } from '@shared/types/message.js'
import type {
  CompactionArchive,
  SessionEntry,
  SessionTreeNode,
  SessionUsage,
  ShakeRegionView,
} from '@shared/types/session-view.js'
import type { ToolResult } from '@shared/types/tool.js'

export type {
  AgentEvent,
  Config,
  LLMCall,
  LLMSegment,
  Message,
  SegmentTrigger,
  Session,
  ToolResult,
}

type Project = {
  id: string
  worktree: string
  vcs: 'git' | null
  name: string | null
  gitRemote: string | null
  gitBranch: string | null
  worktreeMissing?: boolean
  createdAt: number
  updatedAt: number
}

type APIError = {
  status: number
  message: string
  code?: string
  details?: Record<string, unknown>
}

type FileEntry = {
  name: string
  type: 'file' | 'directory'
  ignored?: boolean
}

type GitStatusMap = Record<string, GitStatusCode>

type FileSearchResult = {
  path: string
  type: 'file' | 'directory'
}

type FileContent = {
  path: string
  content: string
}

type ToolListItem = {
  name: string
  description: string
  parameters: unknown
  permission: unknown
}

type CodeReference =
  | { _tag: 'file'; path: string; startLine: number; endLine: number }
  | { _tag: 'message'; messageId: string; blockIndex: number }

type CommitResponse =
  | { committed: true; message: string; hash: string; fileCount: number }
  | { needsReview: true; message: string; suggestions: string[] }

type SessionExport = {
  version: 1
  exportedAt: string
  session: Session
  messages: Message[]
  archives: CompactionArchive[]
}

export type {
  APIError,
  CodeReference,
  CommitResponse,
  CompactionArchive,
  FileContent,
  FileEntry,
  FileSearchResult,
  GitStatusCode,
  GitStatusMap,
  Project,
  SessionEntry,
  SessionExport,
  SessionTreeNode,
  SessionUsage,
  ShakeRegionView,
  ToolListItem,
}
