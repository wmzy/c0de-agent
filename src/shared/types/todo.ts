export type TodoStatus = 'pending' | 'in_progress' | 'completed' | 'abandoned'

export type TodoTask = {
  content: string
  status: TodoStatus
}

export type TodoPhase = {
  name: string
  tasks: TodoTask[]
}

export type TodoInput =
  | { op: 'init'; list?: { phase: string; items: string[] }[]; phase?: string; items?: string[] }
  | { op: 'start'; task: string }
  | { op: 'done'; task?: string; phase?: string }
  | { op: 'drop'; task?: string; phase?: string }
  | { op: 'rm'; task?: string; phase?: string }
  | { op: 'append'; phase: string; items: string[] }
  | { op: 'view' }

export type TodoState = {
  phases: TodoPhase[]
}

export type TodoOpResult = {
  phases: TodoPhase[]
  output: string
}

export function isTodoStatus(v: unknown): v is TodoStatus {
  return v === 'pending' || v === 'in_progress' || v === 'completed' || v === 'abandoned'
}
