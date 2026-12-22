import type { AskQuestion } from './ask.js'
import type { ChatTool } from './llm.js'
import type { Message, Session } from './message.js'
import type { TodoPhase } from './todo.js'
import type { ToolDef, ToolResult } from './tool.js'

type AgentError =
  | { _tag: 'aborted' }
  | { _tag: 'max_turns'; maxTurns: number }
  | { _tag: 'unexpected'; message: string }
  | { _tag: 'provider'; message: string; retryable: boolean }
  | { _tag: 'tool'; toolName: string; message: string }

type PendingToolCall = {
  id: string
  tool: string
  input: unknown
}

type AgentStatus =
  | { _tag: 'idle' }
  | { _tag: 'running'; currentTool?: string; turnCount: number }
  | { _tag: 'paused'; pauseReason: string; pendingToolCall?: PendingToolCall }
  | {
      _tag: 'stopped'
      reason: 'completed' | 'aborted' | 'error'
      error?: AgentError
    }
  | { _tag: 'interrupted' }

type AgentConfig = {
  provider: string
  model: string
  maxTokens?: number
  temperature?: number
  systemPrompt?: string
  tools: string[]
  plugins: string[]
  maxTurns?: number
  agentName?: string
  agentRolePrompt?: string
  reasoningEffort?: 'low' | 'medium' | 'high'
}

type TokenBudget = {
  total: number
  reserved: number
  available: number
  historyBudget: number
  used: number
  keepRecent: number
}

type LLMCall = {
  id: string
  timestamp: number
  usage: { input: number; output: number; cacheRead?: number }
  latency: { firstToken: number; total: number }
  cost: number | null
  thinking?: string
  responseText: string
  finishReason?: string
}

type SegmentTrigger =
  | 'initial'
  | 'model_change'
  | 'tools_change'
  | 'system_prompt_change'
  | 'compaction'
  | 'user_confirmed'

type LLMSegment = {
  id: string
  fingerprint: string
  provider: string
  model: string
  systemPrompt: string
  tools: ChatTool[]
  startedAt: number
  trigger: SegmentTrigger
  agentName?: string
  contextWindow?: number
  calls: LLMCall[]
}

type AgentEvent =
  | { _tag: 'status_change'; status: AgentStatus }
  | { _tag: 'text_delta'; text: string }
  | { _tag: 'tool_call_start'; id: string; tool: string; input: unknown }
  | { _tag: 'tool_call_progress'; id: string; progress: string }
  | { _tag: 'tool_call_end'; id: string; result: ToolResult }
  | { _tag: 'thinking'; text: string }
  | { _tag: 'usage'; input: number; output: number; cacheRead?: number }
  | {
      _tag: 'permission_required'
      toolCallId: string
      tool: string
      input: unknown
    }
  | {
      _tag: 'permission_timeout'
      toolCallId: string
      tool: string
      input: unknown
      timeoutAction: 'pause' | 'deny'
    }
  | {
      _tag: 'permission_expired'
      toolCallId: string
      tool: string
      input: unknown
      timeoutAction: 'pause' | 'deny'
    }
  | { _tag: 'error'; error: AgentError }
  | { _tag: 'stream_discarded'; ruleName: string; reason: string }
  | { _tag: 'llm_detail' }
  | { _tag: 'progress'; message: string; detail?: unknown }
  | {
      _tag: 'subagent_start'
      childId: string
      agentType: string
      description: string
      background: boolean
      model?: string
      startedAt?: number
    }
  | {
      _tag: 'subagent_progress'
      childId: string
      toolName?: string
      status: 'running' | 'completed' | 'failed'
    }
  | { _tag: 'subagent_end'; childId: string; agentType: string; success: boolean; output?: string }
  | {
      _tag: 'compaction_done'
      summary: string
      archiveId?: string
      compactedCount: number
      keptCount: number
    }
  | {
      _tag: 'todo_update'
      phases: TodoPhase[]
    }
  | { _tag: 'ask_required'; askId: string; questions: AskQuestion[] }
  | { _tag: 'ask_resolved'; askId: string }
  | { _tag: 'heartbeat' }
  | { _tag: 'done' }

type AgentState = {
  id: string
  session: Session
  messages: Message[]
  tools: ToolDef[]
  config: AgentConfig
  status: AgentStatus
  abortController: AbortController
  steeringQueue: string[]
  loadedTools?: string[]
  segments: LLMSegment[]
  pendingSegmentTrigger?: SegmentTrigger
  tokenBudget: TokenBudget
  calibrationFactor: number
  todoPhases: TodoPhase[]
  compactionModel?: { provider: string; model: string }
  budgetPauseTriggered?: boolean
  compactionDeadEnd?: boolean
  postCompactionMonitor?: { remaining: number; noTextStreak: number }
  lastRunStartedAt?: number
  toolModeHint?: string
}

export type {
  AgentConfig,
  AgentError,
  AgentEvent,
  AgentState,
  AgentStatus,
  LLMCall,
  LLMSegment,
  PendingToolCall,
  SegmentTrigger,
  TokenBudget,
}
