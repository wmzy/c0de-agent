import { and, asc, eq, inArray, isNotNull, isNull, lt, max, type SQL, sql } from 'drizzle-orm'
import type { DB } from '../db/client.js'
import { kanbanBoards, kanbanCards } from '../db/schema.js'
import { toEpochMs } from '../session/time.js'
import type {
  DeletedKanbanBoard,
  KanbanBoard,
  KanbanBoardWithCards,
  KanbanCard,
  KanbanColumnDef,
  KanbanLabelDef,
  KanbanPriority,
  KanbanStore,
  MergedBoardCounts,
} from '../shared/types/kanban.js'
import { DEFAULT_KANBAN_COLUMNS, KANBAN_PRIORITIES } from '../shared/types/kanban.js'

type BoardRow = typeof kanbanBoards.$inferSelect
type CardRow = typeof kanbanCards.$inferSelect

const DEFAULT_COLUMN_ID = 'todo'
const POSITION_GAP = 1000

const VALID_PRIORITIES = new Set<KanbanPriority>(KANBAN_PRIORITIES)

class KanbanColumnInUseError extends Error {
  constructor(columnNames: string[], cardCount: number, cardIds: string[] = []) {
    const idHint =
      cardIds.length > 0
        ? `（示例卡片 id：${cardIds.slice(0, 5).join('、')}${cardIds.length > 5 ? ' 等' : ''}，可直接按 id 删除这些卡片）`
        : ''
    super(
      `列 [${columnNames.join(', ')}] 中仍有 ${cardCount} 张卡片，无法删除。` +
        `请先移动或删除这些卡片。${idHint}`,
    )
  }
}

class KanbanColumnNotFoundError extends Error {
  constructor(
    public readonly columnId: string,
    availableColumns: string[],
    op: 'add' | 'move',
  ) {
    const avail = availableColumns.length > 0 ? availableColumns.join('、') : '（看板无列）'
    super(
      `列 "${columnId}" 不存在，无法${op === 'add' ? '创建' : '移动'}卡片。` +
        `可用列：${avail}。请改用其中一个列 id。`,
    )
  }
}

class KanbanInvalidPriorityError extends Error {
  constructor(public readonly value: string) {
    super(`无效优先级 "${value}"，允许值：high、medium、low`)
  }
}

class KanbanInvalidPositionError extends Error {
  constructor(public readonly value: number) {
    super(`position 必须为有限数字，收到 ${value}`)
  }
}

class KanbanCardNotFoundError extends Error {
  constructor(public readonly cardId: string) {
    super(`Kanban card not found: ${cardId}`)
  }
}

export function activeBoardWhere(projectId: string) {
  return and(eq(kanbanBoards.projectId, projectId), isNull(kanbanBoards.deletedAt))
}

function rowToBoard(row: BoardRow): KanbanBoard {
  return {
    id: row.id,
    projectId: row.projectId,
    columns: row.columns as KanbanColumnDef[],
    labels: row.labels as KanbanLabelDef[],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function rowToCard(row: CardRow): KanbanCard {
  return {
    id: row.id,
    boardId: row.boardId,
    title: row.title,
    description: row.description,
    columnId: row.columnId,
    priority: row.priority as KanbanPriority,
    position: row.position,
    labels: row.labels as string[],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function createKanbanStore(handle: DB, projectId: string): KanbanStore {
  const db = handle.db
  async function getOrCreateBoardId(): Promise<string> {
    await db
      .insert(kanbanBoards)
      .values({
        projectId,
        columns: [...DEFAULT_KANBAN_COLUMNS] as KanbanColumnDef[],
        labels: [],
      })
      .onConflictDoNothing({ target: kanbanBoards.projectId })

    const [row] = await db
      .select({ id: kanbanBoards.id })
      .from(kanbanBoards)
      .where(activeBoardWhere(projectId))
      .limit(1)
    if (!row) {
      throw new Error(
        `Kanban board for project ${projectId} missing after ensure-insert (unique slot likely held by a soft-deleted row)`,
      )
    }
    return row.id
  }

  async function maxPos(boardId: string, columnId: string): Promise<number> {
    const [row] = await db
      .select({ m: max(kanbanCards.position) })
      .from(kanbanCards)
      .where(and(eq(kanbanCards.boardId, boardId), eq(kanbanCards.columnId, columnId)))
    return row?.m ?? 0
  }

  async function boardColumns(boardId: string): Promise<KanbanColumnDef[]> {
    const [row] = await db
      .select({ columns: kanbanBoards.columns })
      .from(kanbanBoards)
      .where(eq(kanbanBoards.id, boardId))
      .limit(1)
    return (row?.columns ?? []) as KanbanColumnDef[]
  }

  async function currentBoardId(): Promise<string | null> {
    const [row] = await db
      .select({ id: kanbanBoards.id })
      .from(kanbanBoards)
      .where(activeBoardWhere(projectId))
      .limit(1)
    return row?.id ?? null
  }

  async function fetchBoardWithCards(
    boardWhere: SQL | undefined,
  ): Promise<KanbanBoardWithCards | null> {
    const [boardRow] = await db.select().from(kanbanBoards).where(boardWhere).limit(1)
    if (!boardRow) return null
    const cards = await db
      .select()
      .from(kanbanCards)
      .where(eq(kanbanCards.boardId, boardRow.id))
      .orderBy(asc(kanbanCards.columnId), asc(kanbanCards.position))
    return { ...rowToBoard(boardRow), cards: cards.map(rowToCard) }
  }

  async function cardInThisBoard(id: string): Promise<CardRow> {
    const boardId = await currentBoardId()
    if (!boardId) throw new KanbanCardNotFoundError(id)
    const [row] = await db
      .select()
      .from(kanbanCards)
      .where(and(eq(kanbanCards.id, id), eq(kanbanCards.boardId, boardId)))
      .limit(1)
    if (!row) throw new KanbanCardNotFoundError(id)
    return row
  }

  function assertColumn(columns: KanbanColumnDef[], columnId: string, op: 'add' | 'move'): void {
    if (!columns.some((c) => c.id === columnId)) {
      throw new KanbanColumnNotFoundError(
        columnId,
        columns.map((c) => c.id),
        op,
      )
    }
  }

  function assertPriority(priority: unknown): void {
    if (priority !== undefined && !VALID_PRIORITIES.has(priority as KanbanPriority)) {
      throw new KanbanInvalidPriorityError(String(priority))
    }
  }

  return {
    async peekBoard(): Promise<KanbanBoardWithCards | null> {
      return fetchBoardWithCards(activeBoardWhere(projectId))
    },

    async getBoard(): Promise<KanbanBoardWithCards> {
      const boardId = await getOrCreateBoardId()
      const board = await fetchBoardWithCards(eq(kanbanBoards.id, boardId))
      if (!board) throw new Error(`kanban board ${boardId} vanished after ensure`)
      return board
    },

    async addCard(input): Promise<KanbanCard> {
      const boardId = await getOrCreateBoardId()
      const columns = await boardColumns(boardId)
      const columnId = input.columnId ?? columns[0]?.id ?? DEFAULT_COLUMN_ID
      assertColumn(columns, columnId, 'add')
      assertPriority(input.priority)
      const position = (await maxPos(boardId, columnId)) + POSITION_GAP
      const [cardRow] = await db
        .insert(kanbanCards)
        .values({
          boardId,
          title: input.title,
          description: input.description ?? null,
          columnId,
          priority: input.priority ?? 'medium',
          position,
          labels: input.labels ?? [],
        })
        .returning()
      const row = cardRow as CardRow
      return rowToCard(row)
    },

    async updateCard(id, patch): Promise<KanbanCard> {
      assertPriority(patch.priority)
      const existing = await cardInThisBoard(id)
      const [row] = await db
        .update(kanbanCards)
        .set({
          ...(patch.title !== undefined && { title: patch.title }),
          ...(patch.description !== undefined && { description: patch.description }),
          ...(patch.priority !== undefined && { priority: patch.priority }),
          ...(patch.labels !== undefined && { labels: patch.labels }),
          updatedAt: new Date(),
        })
        .where(and(eq(kanbanCards.id, id), eq(kanbanCards.boardId, existing.boardId)))
        .returning()
      if (!row) throw new KanbanCardNotFoundError(id)
      return rowToCard(row)
    },

    async moveCard(id, columnId, position?): Promise<KanbanCard> {
      if (position !== undefined && !Number.isFinite(position)) {
        throw new KanbanInvalidPositionError(position)
      }
      const card = await cardInThisBoard(id)
      const columns = await boardColumns(card.boardId)
      assertColumn(columns, columnId, 'move')
      const newPos = position ?? (await maxPos(card.boardId, columnId)) + POSITION_GAP
      const [row] = await db
        .update(kanbanCards)
        .set({ columnId, position: newPos, updatedAt: new Date() })
        .where(and(eq(kanbanCards.id, id), eq(kanbanCards.boardId, card.boardId)))
        .returning()
      if (!row) throw new KanbanCardNotFoundError(id)
      return rowToCard(row)
    },

    async deleteCard(id): Promise<void> {
      const boardId = await currentBoardId()
      if (!boardId) throw new KanbanCardNotFoundError(id)
      const rows = await db
        .delete(kanbanCards)
        .where(and(eq(kanbanCards.id, id), eq(kanbanCards.boardId, boardId)))
        .returning({ id: kanbanCards.id })
      if (rows.length === 0) throw new KanbanCardNotFoundError(id)
    },

    async updateBoard(patch): Promise<KanbanBoard> {
      const boardId = await getOrCreateBoardId()
      if (patch.columns !== undefined) {
        const cards = await db
          .select({ id: kanbanCards.id, columnId: kanbanCards.columnId })
          .from(kanbanCards)
          .where(eq(kanbanCards.boardId, boardId))
        const newColumnIds = new Set(patch.columns.map((c) => c.id))
        const removedWithCards = new Map<string, number>()
        const orphanCardIds: string[] = []
        for (const card of cards) {
          if (!newColumnIds.has(card.columnId)) {
            removedWithCards.set(card.columnId, (removedWithCards.get(card.columnId) ?? 0) + 1)
            orphanCardIds.push(card.id)
          }
        }
        if (removedWithCards.size > 0) {
          const total = Array.from(removedWithCards.values()).reduce((a, b) => a + b, 0)
          throw new KanbanColumnInUseError(
            Array.from(removedWithCards.keys()),
            total,
            orphanCardIds,
          )
        }
      }
      if (patch.labels !== undefined) {
        const labelIds = new Set(patch.labels.map((l) => l.id))
        const cards = await db
          .select({ id: kanbanCards.id, labels: kanbanCards.labels })
          .from(kanbanCards)
          .where(eq(kanbanCards.boardId, boardId))
        for (const card of cards) {
          const current = (card.labels ?? []) as string[]
          const kept = current.filter((lid) => labelIds.has(lid))
          if (kept.length !== current.length) {
            await db.update(kanbanCards).set({ labels: kept }).where(eq(kanbanCards.id, card.id))
          }
        }
      }
      const [boardRow] = await db
        .update(kanbanBoards)
        .set({
          ...(patch.columns !== undefined && { columns: patch.columns }),
          ...(patch.labels !== undefined && { labels: patch.labels }),
          updatedAt: new Date(),
        })
        .where(activeBoardWhere(projectId))
        .returning()
      const row = boardRow as BoardRow
      return rowToBoard(row)
    },

    async replaceBoard(input): Promise<KanbanBoardWithCards> {
      const boardId = await getOrCreateBoardId()
      await db.transaction(async (tx) => {
        await tx.delete(kanbanCards).where(eq(kanbanCards.boardId, boardId))
        await tx
          .update(kanbanBoards)
          .set({ columns: input.columns, labels: input.labels, updatedAt: new Date() })
          .where(eq(kanbanBoards.id, boardId))
        if (input.cards.length > 0) {
          await tx.insert(kanbanCards).values(
            input.cards.map((c) => ({
              boardId,
              title: c.title,
              description: c.description ?? null,
              columnId: c.columnId,
              priority: c.priority,
              position: c.position,
              labels: c.labels,
            })),
          )
        }
      })
      const board = await fetchBoardWithCards(eq(kanbanBoards.id, boardId))
      if (!board) throw new Error(`kanban board ${boardId} vanished after replace`)
      return board
    },
  }
}

export type { DeletedKanbanBoard }
export {
  createKanbanStore,
  KanbanCardNotFoundError,
  KanbanColumnInUseError,
  KanbanColumnNotFoundError,
  KanbanInvalidPositionError,
  KanbanInvalidPriorityError,
}

function softDeleteBoardSet(projectName?: string | null, worktree?: string | null) {
  return {
    deletedAt: new Date(),
    deletedProjectName: projectName ?? undefined,
    deletedProjectWorktree: worktree ?? undefined,
    purgePendingAt: null,
    updatedAt: new Date(),
  }
}

export async function softDeleteKanbanBoardById(
  handle: DB,
  boardId: string,
  projectName?: string | null,
  worktree?: string | null,
): Promise<boolean> {
  const rows = await handle.db
    .update(kanbanBoards)
    .set(softDeleteBoardSet(projectName, worktree))
    .where(and(eq(kanbanBoards.id, boardId), isNull(kanbanBoards.deletedAt)))
    .returning({ id: kanbanBoards.id })
  return rows.length > 0
}

export async function softDeleteKanbanBoardsByProject(
  db: DB['db'],
  projectId: string,
  projectName: string | null,
  worktree?: string | null,
): Promise<number> {
  const rows = await db
    .update(kanbanBoards)
    .set(softDeleteBoardSet(projectName, worktree))
    .where(activeBoardWhere(projectId))
    .returning({ id: kanbanBoards.id })
  return rows.length
}

export async function softDeleteKanbanBoard(
  handle: DB,
  projectId: string,
  projectName: string | null,
  worktree?: string | null,
): Promise<boolean> {
  return (await softDeleteKanbanBoardsByProject(handle.db, projectId, projectName, worktree)) > 0
}

function toDeletedBoard(b: BoardRow, cardCount: number): DeletedKanbanBoard {
  const toMs = (d: Date | string | number | null | undefined): number | null => {
    if (d == null) return null
    const t = toEpochMs(d)
    return Number.isFinite(t) ? t : null
  }
  return {
    id: b.id,
    projectName: b.deletedProjectName ?? '未知项目',
    cardCount,
    deletedAt: toMs(b.deletedAt) ?? 0,
    purgePendingAt: toMs(b.purgePendingAt),
    deletedProjectWorktree: b.deletedProjectWorktree ?? null,
  }
}

export async function listDeletedKanbanBoards(handle: DB): Promise<DeletedKanbanBoard[]> {
  const boards = await handle.db
    .select()
    .from(kanbanBoards)
    .where(isNotNull(kanbanBoards.deletedAt))
    .orderBy(asc(kanbanBoards.deletedAt))
  if (boards.length === 0) return []
  const counts = await handle.db
    .select({ boardId: kanbanCards.boardId, n: sql<number>`count(*)::int` })
    .from(kanbanCards)
    .where(
      inArray(
        kanbanCards.boardId,
        boards.map((b) => b.id),
      ),
    )
    .groupBy(kanbanCards.boardId)
  const countMap = new Map(counts.map((c) => [c.boardId, c.n]))
  return boards.map((b) => toDeletedBoard(b, countMap.get(b.id) ?? 0))
}

export async function getDeletedKanbanBoard(
  handle: DB,
  boardId: string,
): Promise<DeletedKanbanBoard | null> {
  const [b] = await handle.db
    .select()
    .from(kanbanBoards)
    .where(and(eq(kanbanBoards.id, boardId), isNotNull(kanbanBoards.deletedAt)))
    .limit(1)
  if (!b) return null
  const counts = await handle.db
    .select({ n: sql<number>`count(*)::int` })
    .from(kanbanCards)
    .where(eq(kanbanCards.boardId, boardId))
  return toDeletedBoard(b, counts[0]?.n ?? 0)
}

async function reactivateBoard(tx: DB['db'], boardId: string, projectId: string): Promise<boolean> {
  const rows = await tx
    .update(kanbanBoards)
    .set({
      projectId,
      deletedAt: null,
      deletedProjectName: null,
      deletedProjectWorktree: null,
      purgePendingAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(kanbanBoards.id, boardId), isNotNull(kanbanBoards.deletedAt)))
    .returning({ id: kanbanBoards.id })
  return rows.length > 0
}

export type RestoreKanbanBoardResult =
  { ok: true } | { ok: false; reason: 'BOARD_NOT_FOUND' | 'TARGET_HAS_BOARD' }

export async function restoreKanbanBoard(
  handle: DB,
  boardId: string,
  projectId: string,
): Promise<RestoreKanbanBoardResult> {
  try {
    return await handle.db.transaction(async (tx) => {
      const [active] = await tx
        .select({ id: kanbanBoards.id })
        .from(kanbanBoards)
        .where(activeBoardWhere(projectId))
        .limit(1)
      if (active) return { ok: false, reason: 'TARGET_HAS_BOARD' } as const
      if (!(await reactivateBoard(tx, boardId, projectId))) {
        return { ok: false, reason: 'BOARD_NOT_FOUND' } as const
      }
      return { ok: true } as const
    })
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return { ok: false, reason: 'TARGET_HAS_BOARD' }
    }
    throw err
  }
}

export type MergeKanbanBoardResult =
  ({ ok: true } & MergedBoardCounts) | { ok: false; reason: 'BOARD_NOT_FOUND' }

export async function mergeKanbanBoard(
  handle: DB,
  boardId: string,
  projectId: string,
): Promise<MergeKanbanBoardResult> {
  return await handle.db.transaction(async (tx) => {
    const [src] = await tx
      .select({ id: kanbanBoards.id, columns: kanbanBoards.columns, labels: kanbanBoards.labels })
      .from(kanbanBoards)
      .where(and(eq(kanbanBoards.id, boardId), isNotNull(kanbanBoards.deletedAt)))
      .limit(1)
    if (!src) return { ok: false, reason: 'BOARD_NOT_FOUND' } as const

    const [target] = await tx
      .select({ id: kanbanBoards.id, columns: kanbanBoards.columns, labels: kanbanBoards.labels })
      .from(kanbanBoards)
      .where(activeBoardWhere(projectId))
      .limit(1)

    if (!target) {
      if (!(await reactivateBoard(tx, boardId, projectId))) {
        return { ok: false, reason: 'BOARD_NOT_FOUND' } as const
      }
      return { ok: true, mergedColumns: 0, mergedCards: 0, mergedLabels: 0 } as const
    }

    const srcCols = (src.columns ?? []) as KanbanColumnDef[]
    const targetCols = (target.columns ?? []) as KanbanColumnDef[]
    const targetIds = new Set(targetCols.map((c) => c.id))
    const newCols = srcCols.filter((c) => !targetIds.has(c.id))
    const srcLabels = (src.labels ?? []) as KanbanLabelDef[]
    const targetLabels = (target.labels ?? []) as KanbanLabelDef[]
    const targetLabelIds = new Set(targetLabels.map((l) => l.id))
    const newLabels = srcLabels.filter((l) => !targetLabelIds.has(l.id))
    if (newCols.length > 0 || newLabels.length > 0) {
      await tx
        .update(kanbanBoards)
        .set({
          ...(newCols.length > 0 && { columns: [...targetCols, ...newCols] }),
          ...(newLabels.length > 0 && { labels: [...targetLabels, ...newLabels] }),
          updatedAt: new Date(),
        })
        .where(eq(kanbanBoards.id, target.id))
    }

    const mergedCols = [...targetCols, ...newCols]
    const fallbackCol = mergedCols[0]?.id ?? DEFAULT_COLUMN_ID
    const srcCards = await tx
      .select()
      .from(kanbanCards)
      .where(eq(kanbanCards.boardId, boardId))
      .orderBy(asc(kanbanCards.position))

    const targetMax = await tx
      .select({ columnId: kanbanCards.columnId, m: max(kanbanCards.position) })
      .from(kanbanCards)
      .where(eq(kanbanCards.boardId, target.id))
      .groupBy(kanbanCards.columnId)
    const maxMap = new Map(targetMax.map((r) => [r.columnId, r.m ?? 0]))
    const counters = new Map<string, number>()
    let mergedCards = 0
    for (const card of srcCards) {
      const colId = mergedCols.some((c) => c.id === card.columnId) ? card.columnId : fallbackCol
      const idx = counters.get(colId) ?? 0
      counters.set(colId, idx + 1)
      await tx.insert(kanbanCards).values({
        boardId: target.id,
        title: card.title,
        description: card.description,
        columnId: colId,
        priority: card.priority,
        position: (maxMap.get(colId) ?? 0) + POSITION_GAP * (idx + 1),
        labels: card.labels ?? [],
      })
      mergedCards += 1
    }

    await tx.delete(kanbanBoards).where(eq(kanbanBoards.id, boardId))
    return {
      ok: true,
      mergedColumns: newCols.length,
      mergedCards,
      mergedLabels: newLabels.length,
    } as const
  })
}

export async function permanentlyDeleteKanbanBoard(handle: DB, boardId: string): Promise<number> {
  const rows = await handle.db
    .delete(kanbanBoards)
    .where(and(eq(kanbanBoards.id, boardId), isNotNull(kanbanBoards.deletedAt)))
    .returning({ id: kanbanBoards.id })
  return rows.length
}

export type KanbanTrashPurgeResult = { marked: number; deleted: number }

export async function purgeDeletedKanbanBoards(
  handle: DB,
  retentionMs: number,
  graceMs: number,
): Promise<KanbanTrashPurgeResult> {
  const retentionCutoff = new Date(Date.now() - retentionMs)
  const graceCutoff = new Date(Date.now() - graceMs)
  const rows = await handle.db
    .select({
      id: kanbanBoards.id,
      purgePendingAt: kanbanBoards.purgePendingAt,
    })
    .from(kanbanBoards)
    .where(isNotNull(kanbanBoards.deletedAt))

  const markedRows = await handle.db
    .update(kanbanBoards)
    .set({ purgePendingAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        isNotNull(kanbanBoards.deletedAt),
        lt(kanbanBoards.deletedAt, retentionCutoff),
        isNull(kanbanBoards.purgePendingAt),
      ),
    )
    .returning({ id: kanbanBoards.id })
  const marked = markedRows.length

  const pendingIds = rows
    .filter((r) => r.purgePendingAt && r.purgePendingAt.getTime() < graceCutoff.getTime())
    .map((r) => r.id)
  let deleted = 0
  if (pendingIds.length > 0) {
    const removed = await handle.db
      .delete(kanbanBoards)
      .where(inArray(kanbanBoards.id, pendingIds))
      .returning({ id: kanbanBoards.id })
    deleted = removed.length
  }
  return { marked, deleted }
}
