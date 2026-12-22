import { permissionTimeoutPauseReason } from '@shared/permissions.js'
import type { AgentError, AgentEvent } from '@shared/types/agent.js'
import type { AskAnswers, AskQuestion } from '@shared/types/ask.js'
import type { Message, MessageContent } from '@shared/types/message.js'
import type { RefObject } from 'react'
import { generateId } from '@/hooks/id.js'
import type { ChatRequestOptions } from '@/services/chat.js'
import { broadcastOnChannel } from '@/utils/broadcast.js'

export type SubagentInfo = {
  childId: string
  agentType: string
  description: string
  status: 'running' | 'completed' | 'failed'
  model?: string
  startedAt?: number
  currentTool?: string
  endedAt?: number
}

export type PendingPermission = { toolCallId: string; tool: string; input: unknown }

export type PendingAsk = { askId: string; questions: AskQuestion[] }

export type ChatState = {
  messages: Message[]
  isStreaming: boolean
  usage: { input: number; output: number } | null
  error: string | null
  pendingPermission: PendingPermission | null
  pendingAsk: PendingAsk | null
  queuedCount: number
  permissionTimeout: {
    toolCallId: string
    tool: string
    input: unknown
    timeoutAction: 'pause' | 'deny'
  } | null
  subagents: SubagentInfo[]
  pendingSegmentBreak: PendingSegmentBreak | null
  pendingTrust: PendingTrust | null
  trustPending: boolean
  trustError: string | null
  interrupted: boolean
  abortError: string | null
  attachedRun: boolean
  attachError: string | null
  compactionNotice: string | null
  runPaused: boolean
  runPauseReason: string | null
  workflowProgress: { message: string; detail?: unknown } | null
}

export type PendingSegmentBreak = {
  activeSegment: { provider: string; model: string; tools: string[] }
  text: string
  opts: ChatOpts
  optimisticUserMessageId?: string
}

export type PendingTrust = {
  projectId: string
  projectName: string
  items: Array<{ kind: string; detail: string }>
  text: string
  opts: ChatOpts
  optimisticUserMessageId?: string
}

export type ChatOpts = ChatRequestOptions & { optimisticUserMessageId?: string }

export type SendGate = 'trust' | 'segmentBreak'

export type LastFailure = { reason: string | null; gate: SendGate | null }

export type ChatActions = {
  sendMessage: (content: string, opts?: ChatOpts) => Promise<boolean>
  lastFailure: RefObject<LastFailure>
  abort: () => void
  steer: (message: string) => Promise<boolean>
  confirm: (
    toolCallId: string,
    approved: boolean,
    alwaysAllowTool?: string,
    pending?: PendingPermission,
  ) => void
  answerAsk: (askId: string, answers: AskAnswers) => Promise<boolean>
  confirmBreak: (withCompaction: boolean) => Promise<void>
  cancelBreak: () => void
  confirmTrust: () => Promise<void>
  cancelTrust: () => void
  retry: (content: string, opts?: ChatOpts) => Promise<boolean>
  continueRun: (opts?: ChatOpts) => Promise<boolean>
  reopenPermission: () => void
  denyTimedOutPermission: () => void
  clearInterrupted: () => void
  clearRunPaused: () => void
  clearCompactionNotice: () => void
  attach: () => Promise<void>
  retryAttach: () => void
  reset: () => void
}

export const INITIAL: ChatState = {
  messages: [],
  isStreaming: false,
  usage: null,
  error: null,
  pendingPermission: null,
  pendingAsk: null,
  queuedCount: 0,
  permissionTimeout: null,
  subagents: [],
  pendingSegmentBreak: null,
  pendingTrust: null,
  trustPending: false,
  trustError: null,
  interrupted: false,
  abortError: null,
  attachedRun: false,
  attachError: null,
  compactionNotice: null,
  runPaused: false,
  runPauseReason: null,
  workflowProgress: null,
}

function openAssistantTurnIndex(messages: Message[]): number {
  const idx = messages.length - 1
  const last = messages[idx]
  if (last?.role !== 'assistant') return -1
  return last.content.some((p) => p._tag === 'tool_result') ? -1 : idx
}

function openOrAppendPart(
  state: ChatState,
  append: (content: MessageContent[]) => MessageContent[],
): ChatState {
  const messages = [...state.messages]
  const idx = openAssistantTurnIndex(messages)
  if (idx >= 0) {
    const last = messages[idx] as Message
    messages[idx] = { ...last, content: append([...last.content]) }
  } else {
    messages.push({
      id: generateId(),
      sessionId: '',
      role: 'assistant',
      content: append([]),
      tokenCount: 0,
      createdAt: Date.now(),
    })
  }
  return { ...state, messages }
}

function appendDelta(
  content: MessageContent[],
  tag: 'text' | 'thinking',
  text: string,
): MessageContent[] {
  const lastPart = content[content.length - 1]
  if (lastPart && lastPart._tag === tag) {
    content[content.length - 1] = { ...lastPart, text: lastPart.text + text }
  } else {
    content.push(tag === 'text' ? { _tag: 'text', text } : { _tag: 'thinking', text })
  }
  return content
}

export function reduceChatEvent(state: ChatState, event: AgentEvent): ChatState {
  switch (event._tag) {
    case 'text_delta':
      return openOrAppendPart(state, (content) => appendDelta(content, 'text', event.text))
    case 'thinking':
      return openOrAppendPart(state, (content) => appendDelta(content, 'thinking', event.text))
    case 'tool_call_start': {
      const part: MessageContent = {
        _tag: 'tool_call',
        id: event.id,
        tool: event.tool,
        input: event.input,
      }
      return openOrAppendPart(state, (content) => [...content, part])
    }
    case 'tool_call_end': {
      const messages = state.messages.map((m) => {
        if (m.role !== 'assistant') return m
        const hasCall = m.content.some((p) => p._tag === 'tool_call' && p.id === event.id)
        if (!hasCall) return m
        return {
          ...m,
          content: [
            ...m.content,
            {
              _tag: 'tool_result',
              id: event.id,
              tool: '',
              output: event.result,
            } as MessageContent,
          ],
        }
      })
      return { ...state, messages }
    }
    case 'usage':
      return { ...state, usage: { input: event.input, output: event.output } }
    case 'stream_discarded': {
      const messages = [...state.messages]
      const idx = openAssistantTurnIndex(messages)
      if (idx < 0) return state
      const last = messages[idx] as Message
      const kept = last.content.filter((p) => p._tag !== 'text' && p._tag !== 'thinking')
      if (kept.length === 0) {
        messages.splice(idx, 1)
      } else {
        messages[idx] = { ...last, content: kept }
      }
      return { ...state, messages }
    }
    case 'llm_detail':
      return state
    case 'subagent_start': {
      const subagents = [
        ...state.subagents.filter((s) => s.childId !== event.childId),
        {
          childId: event.childId,
          agentType: event.agentType,
          description: event.description,
          status: 'running' as const,
          ...(event.model ? { model: event.model } : {}),
          ...(event.startedAt !== undefined
            ? { startedAt: event.startedAt }
            : { startedAt: Date.now() }),
        },
      ]
      return { ...state, subagents }
    }
    case 'subagent_progress': {
      let changed = false
      const subagents = state.subagents.map((s) => {
        if (s.childId !== event.childId) return s
        changed = true
        return {
          ...s,
          status: event.status,
          ...(event.toolName ? { currentTool: event.toolName } : {}),
        }
      })
      return changed ? { ...state, subagents } : state
    }
    case 'progress':
      return { ...state, workflowProgress: { message: event.message, detail: event.detail } }
    case 'subagent_end': {
      const subagents = state.subagents.map((s) =>
        s.childId === event.childId
          ? {
              ...s,
              status: (event.success ? 'completed' : 'failed') as 'completed' | 'failed',
              endedAt: Date.now(),
              currentTool: undefined,
            }
          : s,
      )
      return { ...state, subagents }
    }
    case 'permission_required':
      return {
        ...state,
        pendingPermission: { toolCallId: event.toolCallId, tool: event.tool, input: event.input },
      }
    case 'ask_required':
      return { ...state, pendingAsk: { askId: event.askId, questions: event.questions } }
    case 'ask_resolved':
      return state.pendingAsk?.askId === event.askId ? { ...state, pendingAsk: null } : state
    case 'heartbeat':
      return state
    case 'permission_timeout':
      return {
        ...state,
        pendingPermission: null,
        permissionTimeout: {
          toolCallId: event.toolCallId,
          tool: event.tool,
          input: event.input,
          timeoutAction: event.timeoutAction,
        },
      }
    case 'permission_expired':
      return {
        ...state,
        pendingPermission: null,
        permissionTimeout: null,
        runPaused: event.timeoutAction === 'pause',
        runPauseReason:
          event.timeoutAction === 'pause' ? permissionTimeoutPauseReason('对话') : null,
      }
    case 'status_change':
      return {
        ...state,
        runPaused: event.status._tag === 'paused',
        runPauseReason: event.status._tag === 'paused' ? (event.status.pauseReason ?? null) : null,
      }
    case 'error':
      return { ...state, error: errorToMessage(event.error), workflowProgress: null }
    case 'compaction_done':
      return {
        ...state,
        compactionNotice: `已自动压缩上下文：${event.compactedCount} 条历史被摘要，保留最近 ${event.keptCount} 条。可在归档面板查看原始内容。`,
      }
    case 'done':
      return {
        ...state,
        isStreaming: false,
        pendingPermission: null,
        pendingAsk: null,
        queuedCount: 0,
        attachedRun: false,
        runPaused: false,
        runPauseReason: null,
        workflowProgress: null,
      }
    default:
      return state
  }
}

export const SEALED_TOOL_REASON =
  '本次运行已结束，未收到该工具的执行结果（工具可能未执行，或结果已丢失）'

export function sealInFlightTools(messages: Message[]): Message[] {
  let changed = false
  const next = messages.map((message) => {
    if (message.role !== 'assistant') return message
    const settled = new Set<string>()
    for (const part of message.content) {
      if (part._tag === 'tool_result') settled.add(part.id)
    }
    const pending = message.content.filter(
      (part): part is Extract<MessageContent, { _tag: 'tool_call' }> =>
        part._tag === 'tool_call' && !settled.has(part.id),
    )
    if (pending.length === 0) return message
    changed = true
    return {
      ...message,
      content: [
        ...message.content,
        ...pending.map(
          (part): MessageContent => ({
            _tag: 'tool_result',
            id: part.id,
            tool: '',
            output: { _tag: 'error', error: SEALED_TOOL_REASON },
          }),
        ),
      ],
    }
  })
  return changed ? next : messages
}

function errorToMessage(err: AgentError): string {
  switch (err._tag) {
    case 'aborted':
      return '已中止'
    case 'max_turns':
      return `达到最大轮数 ${err.maxTurns}`
    case 'unexpected':
      return err.message
    case 'provider':
      return err.message
    case 'tool':
      return `工具 ${err.toolName} 错误: ${err.message}`
  }
}

export const RUN_CHANNEL = 'c0de-run-state'
export const TAB_ID =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2)

export type RunStateMessage = { from: string; sessionId: string; active: boolean }

export function broadcastRunState(msg: Omit<RunStateMessage, 'from'>): void {
  broadcastOnChannel(RUN_CHANNEL, { ...msg, from: TAB_ID })
}
