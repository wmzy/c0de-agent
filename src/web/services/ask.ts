import type { AskAnswers, AskQuestion } from '@shared/types/ask.js'
import { get, post } from '@/services/api.js'

type PendingAsk = {
  askId: string
  sessionId: string
  questions: AskQuestion[]
}

const askAPI = {
  pending: (sessionId: string) =>
    get<{ pending: PendingAsk | null }>(`/api/ask/${encodeURIComponent(sessionId)}/pending`),
  answer: (askId: string, answers: AskAnswers) =>
    post<{ ok: boolean }>(`/api/ask/${encodeURIComponent(askId)}/answer`, { answers }),
}

export type { PendingAsk }
export { askAPI }
