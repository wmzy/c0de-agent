import type {
  DeletedKanbanBoard,
  KanbanBoard,
  KanbanBoardWithCards,
  KanbanCard,
  KanbanColumnDef,
  KanbanLabelDef,
  KanbanPriority,
  MergedBoardCounts,
} from '@shared/types/kanban.js'
import { del, get, patch, post } from '@/services/api.js'

export type * from '@shared/types/kanban.js'

const kanbanAPI = {
  get: (projectId: string) => get<KanbanBoardWithCards>(`/api/kanban/${projectId}`),
  updateBoard: (
    projectId: string,
    changes: { columns?: KanbanColumnDef[]; labels?: KanbanLabelDef[] },
  ) => patch<KanbanBoard>(`/api/kanban/${projectId}`, changes),
  addCard: (
    projectId: string,
    input: {
      title: string
      description?: string | null
      columnId?: string
      priority?: KanbanPriority
      labels?: string[]
    },
  ) => post<KanbanCard>(`/api/kanban/${projectId}/cards`, input),
  updateCard: (
    projectId: string,
    cardId: string,
    changes: {
      title?: string
      description?: string | null
      priority?: KanbanPriority
      labels?: string[]
      columnId?: string
      position?: number
    },
  ) => patch<KanbanCard>(`/api/kanban/${projectId}/cards/${cardId}`, changes),
  deleteCard: (projectId: string, cardId: string) =>
    del<{ ok: boolean }>(`/api/kanban/${projectId}/cards/${cardId}`),
  exportBoard: (projectId: string) => get<unknown>(`/api/kanban/${projectId}/export`),
  deletedBoards: () => get<{ boards: DeletedKanbanBoard[] }>('/api/kanban/deleted'),
  restoreDeletedBoard: (boardId: string, projectId: string) =>
    post<{ ok: boolean; merged?: MergedBoardCounts }>(`/api/kanban/deleted/${boardId}/restore`, {
      projectId,
      merge: true,
    }),
  restoreDeletedBoardToOriginal: (boardId: string) =>
    post<{
      ok: boolean
      merged?: MergedBoardCounts
      recreatedProject?: { id: string; name: string | null }
    }>(`/api/kanban/deleted/${boardId}/restore`, { rebuild: true, merge: true }),
  destroyDeletedBoard: (boardId: string) => del<{ ok: boolean }>(`/api/kanban/deleted/${boardId}`),
  importBoard: (projectId: string, data: unknown) =>
    post<{ ok: boolean; cardCount: number }>(`/api/kanban/${projectId}/import`, data),
}

export { kanbanAPI }

export function kanbanKey(projectId: string) {
  return ['kanban', projectId] as const
}

export function deletedKanbanKey() {
  return ['kanban', 'deleted'] as const
}

export function kanbanRootKey() {
  return ['kanban'] as const
}
