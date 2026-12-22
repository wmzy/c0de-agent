import type { Message } from '../shared/types/message.js'

const RECENT_MESSAGE_COUNT = 8
const PER_MESSAGE_CHARS = 600
export const PREDICTION_SKIP_REPLY = 'NO_PREDICTION'
const MAX_PREDICTION_LENGTH = 500
export const ASSIST_MAX_TOKENS = 256
export const ASSIST_DEADLINE_MS = 15_000
const WRAPPING_QUOTES = /^(?:"([^"]*)"|“([^“”]*)”|`([^`]*)`)$/

function messageText(message: Message): string {
  return message.content
    .filter((p) => p._tag === 'text' || p._tag === 'steering')
    .map((p) => (p as { text: string }).text)
    .join(' ')
    .trim()
}

export function recentTranscript(messages: readonly Message[]): string {
  const recent = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-RECENT_MESSAGE_COUNT)
    .map((m) => {
      const text = messageText(m).slice(0, PER_MESSAGE_CHARS)
      return text ? `${m.role === 'user' ? '用户' : '助手'}: ${text}` : null
    })
    .filter((line): line is string => line !== null)
  return recent.join('\n')
}

export function buildPredictionPrompt(transcript: string): string {
  return [
    '预测这段对话中用户的下一条消息。只回复那条消息本身，完全按用户会打出来的样子。',
    '- 用用户的口吻：他们的语言、语气与惯用长度，只从用户自己发的消息判断。',
    '- 跟进最新的助手回复：批准、转向、询问下一步，或汇报一个结果。',
    '- 一行，简短（通常 20 字以内）；不要引号、编号、前缀或 markdown。',
    '- 没有把握时只回复 NO_PREDICTION。',
    '',
    '对话：',
    transcript,
  ].join('\n')
}

export function buildRecapPrompt(transcript: string): string {
  return [
    '用户离开了一会儿，现在回来了。用与对话一致的语言写一行回顾：40 字以内、1-2 句纯文本、无 markdown。',
    '先讲总体目标与当前进行到哪，再给一个下一步动作。跳过根因分析、实现细节与次要待办。',
    '',
    '对话：',
    transcript,
  ].join('\n')
}

export function sanitizePrediction(reply: string | undefined | null): string | null {
  const trimmed = (reply ?? '').trim()
  if (!trimmed || trimmed === PREDICTION_SKIP_REPLY) return null
  const unwrapped = WRAPPING_QUOTES.exec(trimmed)
  const text = (unwrapped?.[1] ?? unwrapped?.[2] ?? unwrapped?.[3] ?? trimmed).trim()
  if (!text || text === PREDICTION_SKIP_REPLY) return null
  if (text.length > MAX_PREDICTION_LENGTH) return null
  return text
}

export function sanitizeRecap(reply: string | undefined | null): string | null {
  const text = (reply ?? '').trim().replace(/\s+/g, ' ')
  if (!text) return null
  return text.length > 200 ? text.slice(0, 200) : text
}

export { RECENT_MESSAGE_COUNT }
