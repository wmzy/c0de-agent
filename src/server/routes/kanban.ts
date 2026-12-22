import { existsSync } from 'node:fs'
import { type Context, Hono } from 'hono'
import {
  createKanbanStore,
  getDeletedKanbanBoard,
  KanbanCardNotFoundError,
  KanbanColumnInUseError,
  KanbanColumnNotFoundError,
  KanbanInvalidPositionError,
  KanbanInvalidPriorityError,
  listDeletedKanbanBoards,
  mergeKanbanBoard,
  permanentlyDeleteKanbanBoard,
  restoreKanbanBoard,
} from '../../kanban/index.js'
import { fromDirectory } from '../../project/index.js'
import {
  KANBAN_PRIORITIES,
  type KanbanColumnDef,
  type KanbanLabelDef,
  type KanbanPriority,
} from '../../shared/types/kanban.js'
import { apiError } from '../middleware/error.js'
import { uuidParamGuard } from '../middleware/uuid-param.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404 } from '../util/project-guard.js'

const VALID_PRIORITIES = new Set<string>(KANBAN_PRIORITIES)

function isValidColumnDef(v: unknown): v is KanbanColumnDef {
  return (
    v !== null &&
    typeof v === 'object' &&
    typeof (v as { id?: unknown }).id === 'string' &&
    typeof (v as { name?: unknown }).name === 'string'
  )
}

function isValidLabelDef(v: unknown): v is KanbanLabelDef {
  return (
    v !== null &&
    typeof v === 'object' &&
    typeof (v as { id?: unknown }).id === 'string' &&
    typeof (v as { name?: unknown }).name === 'string' &&
    typeof (v as { color?: unknown }).color === 'string'
  )
}

function isValidStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

function hasDuplicateIds(items: Array<{ id: string }>): boolean {
  return new Set(items.map((x) => x.id)).size !== items.length
}

const BOARD_NOT_FOUND_MESSAGE = '看板不存在或不在回收站'

function validateCardFields(c: Context, body: Record<string, unknown>): Response | undefined {
  if (
    body.description !== undefined &&
    body.description !== null &&
    typeof body.description !== 'string'
  ) {
    return apiError(c, 400, 'INVALID_INPUT', 'description must be a string or null')
  }
  if (body.columnId !== undefined && typeof body.columnId !== 'string') {
    return apiError(c, 400, 'INVALID_INPUT', 'columnId must be a string')
  }
  if (
    body.priority !== undefined &&
    (typeof body.priority !== 'string' || !VALID_PRIORITIES.has(body.priority))
  ) {
    return apiError(c, 400, 'INVALID_PRIORITY', 'priority must be high/medium/low')
  }
  if (body.labels !== undefined && !isValidStringArray(body.labels)) {
    return apiError(c, 400, 'INVALID_LABELS', 'labels must be an array of strings')
  }
  return undefined
}

function mapKanbanStoreError(c: Context, err: unknown): Response {
  if (err instanceof KanbanCardNotFoundError) {
    return apiError(c, 404, 'CARD_NOT_FOUND', err.message)
  }
  if (err instanceof KanbanColumnInUseError) {
    return apiError(c, 409, 'KANBAN_COLUMN_IN_USE', err.message)
  }
  if (err instanceof KanbanColumnNotFoundError) {
    return apiError(c, 400, 'KANBAN_COLUMN_NOT_FOUND', err.message)
  }
  if (err instanceof KanbanInvalidPriorityError) {
    return apiError(c, 400, 'INVALID_PRIORITY', err.message)
  }
  if (err instanceof KanbanInvalidPositionError) {
    return apiError(c, 400, 'INVALID_POSITION', err.message)
  }
  throw err
}

function createKanbanRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  const guardBoardId = uuidParamGuard('boardId', 'BOARD_NOT_FOUND', BOARD_NOT_FOUND_MESSAGE)
  app.use('/deleted/:boardId', guardBoardId)
  app.use('/deleted/:boardId/*', guardBoardId)

  app.get('/deleted', async (c) => {
    return c.json({ boards: await listDeletedKanbanBoards(ctx.db) })
  })

  app.post('/deleted/:boardId/restore', async (c) => {
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body
    const boardId = c.req.param('boardId')
    const merge = body.merge === true

    let targetProjectId: string
    let recreatedProject: { id: string; name: string | null } | undefined
    let targetHasBoardMessage: string

    if (body.rebuild === true) {
      const board = await getDeletedKanbanBoard(ctx.db, boardId)
      if (!board) return apiError(c, 404, 'BOARD_NOT_FOUND', BOARD_NOT_FOUND_MESSAGE)
      if (!board.deletedProjectWorktree) {
        return apiError(
          c,
          400,
          'NO_ORIGINAL_WORKTREE',
          '该看板未记录原项目目录，无法重建原项目；请改为恢复到现有项目',
        )
      }
      if (!existsSync(board.deletedProjectWorktree)) {
        return apiError(
          c,
          409,
          'ORIGINAL_DIR_MISSING',
          '原项目目录已不存在，无法重建；请改为恢复到现有项目',
        )
      }
      const project = await fromDirectory(ctx.db, board.deletedProjectWorktree)
      targetProjectId = project.id
      recreatedProject = { id: project.id, name: project.name }
      targetHasBoardMessage = '原项目已存在看板，无法覆盖'
    } else {
      const projectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : ''
      if (!projectId) return apiError(c, 400, 'PROJECT_REQUIRED', '恢复目标项目（projectId）必填')
      const target = await getProjectOr404(ctx.db, c, projectId, '恢复目标项目不存在')
      if (!target.ok) return target.response
      targetProjectId = projectId
      targetHasBoardMessage = '目标项目已有看板，请先导出/删除目标看板后再恢复'
    }

    if (merge) {
      const result = await mergeKanbanBoard(ctx.db, boardId, targetProjectId)
      if (result.ok) {
        return c.json({
          ok: true,
          merged: result,
          ...(recreatedProject ? { recreatedProject } : {}),
        })
      }
      return apiError(c, 404, 'BOARD_NOT_FOUND', BOARD_NOT_FOUND_MESSAGE)
    }
    const result = await restoreKanbanBoard(ctx.db, boardId, targetProjectId)
    if (result.ok) {
      return c.json({ ok: true, ...(recreatedProject ? { recreatedProject } : {}) })
    }
    if (result.reason === 'TARGET_HAS_BOARD') {
      return apiError(c, 409, 'TARGET_HAS_BOARD', targetHasBoardMessage)
    }
    return apiError(c, 404, 'BOARD_NOT_FOUND', BOARD_NOT_FOUND_MESSAGE)
  })

  app.delete('/deleted/:boardId', async (c) => {
    const count = await permanentlyDeleteKanbanBoard(ctx.db, c.req.param('boardId'))
    if (count === 0) return apiError(c, 404, 'BOARD_NOT_FOUND', BOARD_NOT_FOUND_MESSAGE)
    return c.json({ ok: true })
  })

  const guardProject = async (
    c: Context,
    next: () => Promise<void>,
  ): Promise<Response | undefined> => {
    const target = await getProjectOr404(ctx.db, c, c.req.param('projectId') ?? '')
    if (!target.ok) return target.response
    await next()
  }
  app.use('/:projectId', guardProject)
  app.use('/:projectId/*', guardProject)

  app.use('/:projectId/cards/:cardId', uuidParamGuard('cardId', 'CARD_NOT_FOUND', '卡片不存在'))

  app.get('/:projectId', async (c) => {
    const projectId = c.req.param('projectId')
    const store = createKanbanStore(ctx.db, projectId)
    const board = await store.getBoard()
    return c.json(board)
  })

  app.get('/:projectId/export', async (c) => {
    const projectId = c.req.param('projectId')
    const store = createKanbanStore(ctx.db, projectId)
    const board = await store.peekBoard()
    if (!board) {
      return apiError(c, 404, 'BOARD_NOT_FOUND', '该项目尚未初始化看板')
    }
    return c.json({
      version: 1,
      exportedAt: new Date().toISOString(),
      projectId,
      columns: board.columns,
      labels: board.labels,
      cards: board.cards.map(
        ({ id: _id, boardId: _b, createdAt: _c, updatedAt: _u, ...card }) => card,
      ),
    })
  })

  app.post('/:projectId/import', async (c) => {
    const projectId = c.req.param('projectId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { body } = parsed
    if (body.version !== 1 || !Array.isArray(body.columns) || !Array.isArray(body.cards)) {
      return apiError(
        c,
        400,
        'INVALID_EXPORT',
        '无效的看板导出 JSON：需要 version/columns/cards 字段',
      )
    }
    if (!body.columns.every(isValidColumnDef)) {
      return apiError(c, 400, 'INVALID_EXPORT', 'columns 条目必须是 { id, name } 对象')
    }
    if (Array.isArray(body.labels) && !body.labels.every(isValidLabelDef)) {
      return apiError(c, 400, 'INVALID_EXPORT', 'labels 条目必须是 { id, name, color } 对象')
    }
    const columns = body.columns as KanbanColumnDef[]
    if (hasDuplicateIds(columns)) {
      return apiError(c, 400, 'INVALID_EXPORT', 'columns 包含重复的 id')
    }
    const MAX_IMPORT_COLUMNS = 100
    const MAX_IMPORT_LABELS = 200
    const MAX_IMPORT_CARDS = 20000
    if (body.columns.length > MAX_IMPORT_COLUMNS) {
      return apiError(
        c,
        400,
        'IMPORT_TOO_LARGE',
        `导入列数 ${body.columns.length} 超过上限 ${MAX_IMPORT_COLUMNS}`,
      )
    }
    if (Array.isArray(body.labels) && body.labels.length > MAX_IMPORT_LABELS) {
      return apiError(
        c,
        400,
        'IMPORT_TOO_LARGE',
        `导入标签数 ${body.labels.length} 超过上限 ${MAX_IMPORT_LABELS}`,
      )
    }
    if (body.cards.length > MAX_IMPORT_CARDS) {
      return apiError(
        c,
        400,
        'IMPORT_TOO_LARGE',
        `导入卡片数 ${body.cards.length} 超过上限 ${MAX_IMPORT_CARDS}`,
      )
    }
    const labels = Array.isArray(body.labels) ? (body.labels as KanbanLabelDef[]) : []
    const cards = (body.cards as Array<Record<string, unknown>>)
      .filter(
        (card) =>
          card !== null &&
          typeof card === 'object' &&
          typeof card.title === 'string' &&
          card.title.length > 0 &&
          typeof card.columnId === 'string' &&
          typeof card.priority === 'string',
      )
      .map((card) => ({
        title: card.title as string,
        description: typeof card.description === 'string' ? card.description : null,
        columnId: card.columnId as string,
        priority: (card.priority === 'high' || card.priority === 'medium' || card.priority === 'low'
          ? card.priority
          : 'medium') as KanbanPriority,
        position:
          typeof card.position === 'number' && Number.isFinite(card.position) ? card.position : 0,
        labels: Array.isArray(card.labels)
          ? (card.labels as string[]).filter((l): l is string => typeof l === 'string')
          : [],
      }))
    const columnIds = new Set(columns.map((col) => col.id))
    const orphanCards = cards.filter((card) => !columnIds.has(card.columnId))
    if (orphanCards.length > 0) {
      return apiError(
        c,
        400,
        'INVALID_CARDS',
        `${orphanCards.length} 张卡片引用了不存在的列（${[...new Set(orphanCards.map((x) => x.columnId))].join(', ')}）`,
      )
    }
    const store = createKanbanStore(ctx.db, projectId)
    const board = await store.replaceBoard({ columns, labels, cards })
    return c.json({ ok: true, cardCount: board.cards.length })
  })

  app.patch('/:projectId', async (c) => {
    const projectId = c.req.param('projectId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body
    if (body.columns !== undefined) {
      if (!Array.isArray(body.columns) || !body.columns.every(isValidColumnDef)) {
        return apiError(c, 400, 'INVALID_COLUMNS', 'columns 必须是 { id, name } 对象数组')
      }
      if (hasDuplicateIds(body.columns as KanbanColumnDef[])) {
        return apiError(c, 400, 'INVALID_COLUMNS', 'columns 包含重复的 id')
      }
    }
    if (body.labels !== undefined) {
      if (!Array.isArray(body.labels) || !body.labels.every(isValidLabelDef)) {
        return apiError(c, 400, 'INVALID_LABELS', 'labels 必须是 { id, name, color } 对象数组')
      }
      if (hasDuplicateIds(body.labels as KanbanLabelDef[])) {
        return apiError(c, 400, 'INVALID_LABELS', 'labels 包含重复的 id')
      }
    }
    const store = createKanbanStore(ctx.db, projectId)
    try {
      const board = await store.updateBoard({
        ...(body.columns !== undefined && { columns: body.columns as KanbanColumnDef[] }),
        ...(body.labels !== undefined && { labels: body.labels as KanbanLabelDef[] }),
      })
      return c.json(board)
    } catch (err) {
      return mapKanbanStoreError(c, err)
    }
  })

  app.post('/:projectId/cards', async (c) => {
    const projectId = c.req.param('projectId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!title) return apiError(c, 400, 'INVALID_INPUT', 'title is required')
    const fieldError = validateCardFields(c, body)
    if (fieldError) return fieldError
    const store = createKanbanStore(ctx.db, projectId)
    try {
      const card = await store.addCard({
        title,
        description: (body.description as string) ?? null,
        columnId: body.columnId as string | undefined,
        priority: body.priority as KanbanPriority | undefined,
        labels: body.labels as string[] | undefined,
      })
      return c.json(card, 201)
    } catch (err) {
      return mapKanbanStoreError(c, err)
    }
  })

  app.patch('/:projectId/cards/:cardId', async (c) => {
    const projectId = c.req.param('projectId')
    const cardId = c.req.param('cardId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body
    if (body.title !== undefined && (typeof body.title !== 'string' || body.title.trim() === '')) {
      return apiError(c, 400, 'INVALID_INPUT', 'title must be a non-empty string')
    }
    const fieldError = validateCardFields(c, body)
    if (fieldError) return fieldError
    const store = createKanbanStore(ctx.db, projectId)

    try {
      if (body.columnId !== undefined) {
        const card = await store.moveCard(
          cardId,
          body.columnId as string,
          body.position as number | undefined,
        )
        return c.json(card)
      }

      const card = await store.updateCard(cardId, {
        ...(body.title !== undefined && { title: body.title as string }),
        ...(body.description !== undefined && {
          description: body.description as string | null,
        }),
        ...(body.priority !== undefined && { priority: body.priority as KanbanPriority }),
        ...(body.labels !== undefined && { labels: body.labels as string[] }),
      })
      return c.json(card)
    } catch (err) {
      return mapKanbanStoreError(c, err)
    }
  })

  app.delete('/:projectId/cards/:cardId', async (c) => {
    const projectId = c.req.param('projectId')
    const cardId = c.req.param('cardId')
    const store = createKanbanStore(ctx.db, projectId)
    try {
      await store.deleteCard(cardId)
    } catch (err) {
      return mapKanbanStoreError(c, err)
    }
    return c.json({ ok: true })
  })

  return app
}

export { createKanbanRoute }
