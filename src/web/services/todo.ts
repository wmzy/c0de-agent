import type {
  TodoInput as TodoOp,
  TodoOpResult,
  TodoPhase,
  TodoState,
  TodoTask,
  TodoStatus as TodoTaskStatus,
} from '@shared/types/todo.js'
import { get, post } from '@/services/api.js'

export type { TodoOp, TodoOpResult, TodoPhase, TodoState, TodoTask, TodoTaskStatus }

const todoAPI = {
  get: (sessionId: string) => get<TodoState>(`/api/todo/${sessionId}`),
  exec: (sessionId: string, op: TodoOp) => post<TodoOpResult>(`/api/todo/${sessionId}`, op),
}

export { todoAPI }

export function todoKey(sessionId: string) {
  return ['todo', sessionId] as const
}
