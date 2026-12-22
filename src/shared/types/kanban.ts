type KanbanColumnDef = {
  id: string
  name: string
}

type KanbanLabelDef = {
  id: string
  name: string
  color: string
}

const KANBAN_PRIORITIES = ['high', 'medium', 'low'] as const

type KanbanPriority = (typeof KANBAN_PRIORITIES)[number]

type KanbanCard = {
  id: string
  boardId: string
  title: string
  description: string | null
  columnId: string
  priority: KanbanPriority
  position: number
  labels: string[]
  createdAt: string
  updatedAt: string
}

type KanbanBoard = {
  id: string
  projectId: string | null
  columns: KanbanColumnDef[]
  labels: KanbanLabelDef[]
  createdAt: string
  updatedAt: string
}

type KanbanBoardWithCards = KanbanBoard & {
  cards: KanbanCard[]
}

type DeletedKanbanBoard = {
  id: string
  projectName: string
  cardCount: number
  deletedAt: number
  purgePendingAt: number | null
  deletedProjectWorktree: string | null
}

type MergedBoardCounts = {
  mergedColumns: number
  mergedCards: number
  mergedLabels: number
}

const DEFAULT_KANBAN_COLUMNS: readonly KanbanColumnDef[] = [
  { id: 'todo', name: '待办' },
  { id: 'in_progress', name: '进行中' },
  { id: 'in_review', name: '审核中' },
  { id: 'done', name: '已完成' },
  { id: 'cancelled', name: '已取消' },
] as const

const KANBAN_LABEL_COLORS: readonly string[] = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
] as const

interface KanbanStore {
  getBoard(): Promise<KanbanBoardWithCards>
  peekBoard(): Promise<KanbanBoardWithCards | null>
  addCard(input: {
    title: string
    description?: string | null
    columnId?: string
    priority?: KanbanPriority
    labels?: string[]
  }): Promise<KanbanCard>
  updateCard(
    id: string,
    patch: {
      title?: string
      description?: string | null
      priority?: KanbanPriority
      labels?: string[]
    },
  ): Promise<KanbanCard>
  moveCard(id: string, columnId: string, position?: number): Promise<KanbanCard>
  deleteCard(id: string): Promise<void>
  updateBoard(patch: {
    columns?: KanbanColumnDef[]
    labels?: KanbanLabelDef[]
  }): Promise<KanbanBoard>
  replaceBoard(input: {
    columns: KanbanColumnDef[]
    labels: KanbanLabelDef[]
    cards: Array<{
      title: string
      description?: string | null
      columnId: string
      priority: KanbanPriority
      position: number
      labels: string[]
    }>
  }): Promise<KanbanBoardWithCards>
}

export type {
  DeletedKanbanBoard,
  KanbanBoard,
  KanbanBoardWithCards,
  KanbanCard,
  KanbanColumnDef,
  KanbanLabelDef,
  KanbanPriority,
  KanbanStore,
  MergedBoardCounts,
}

export { DEFAULT_KANBAN_COLUMNS, KANBAN_LABEL_COLORS, KANBAN_PRIORITIES }
