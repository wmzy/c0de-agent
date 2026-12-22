import type { TodoTaskStatus } from '@/services/todo.js'

export type TaskStatus = TodoTaskStatus

export const TASK_ICONS: Record<TaskStatus, string> = {
  completed: '✓',
  in_progress: '→',
  abandoned: '✕',
  pending: '○',
}

export const STATUS_COLORS: Record<TaskStatus, string> = {
  completed: 'var(--haze-color-success)',
  in_progress: 'var(--haze-color-primary)',
  abandoned: 'var(--haze-color-text-secondary)',
  pending: 'var(--haze-color-text-secondary)',
}
