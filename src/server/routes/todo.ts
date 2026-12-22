import { Hono } from 'hono'
import { appendMessage, getMessages } from '../../session/message.js'
import { generateId } from '../../shared/index.js'
import type { MessageContent } from '../../shared/types/message.js'
import type { TodoPhaseLike } from '../../shared/types/tool.js'
import {
  formatSummary,
  getLatestTodoPhasesFromMessages,
  type TodoPhase,
  todoTool,
} from '../../tools/builtin/todo.js'
import { validateInput } from '../../tools/validate.js'
import { apiError } from '../middleware/error.js'
import { uuidParamGuard } from '../middleware/uuid-param.js'
import { getLiveSessionOr404 } from '../runtime/session-guards.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { SESSION_NOT_FOUND_MESSAGE } from './session.js'

function makeTodoCtx(phases: TodoPhase[], abort: AbortSignal) {
  let state = phases
  return {
    cwd: '/',
    session: { id: '', cwd: '/' },
    abort,
    todoState: {
      get: () => state,
      set: (p: TodoPhaseLike[]) => {
        state = p as TodoPhase[]
      },
    },
  }
}

async function loadPhases(
  ctx: ServerContext,
  sessionId: string,
): Promise<{ phases: TodoPhase[]; run: ReturnType<ServerContext['agentManager']['get']> }> {
  const run = ctx.agentManager.get(sessionId)
  if (run) return { phases: run.state.todoPhases as TodoPhase[], run }
  const messages = await getMessages(ctx.db, sessionId)
  return { phases: getLatestTodoPhasesFromMessages(messages), run: undefined }
}

function createTodoRoute(ctx: ServerContext): Hono {
  const app = new Hono()

  app.use('/:sessionId', uuidParamGuard('sessionId', 'NOT_FOUND', SESSION_NOT_FOUND_MESSAGE))

  app.get('/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId')
    const { phases } = await loadPhases(ctx, sessionId)
    return c.json({ phases })
  })

  app.post('/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId')
    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const body = parsed.body

    const live = await getLiveSessionOr404(ctx, c, sessionId)
    if (!live.ok) return live.response

    const validation = validateInput(todoTool.parameters, body)
    if (!validation.valid) {
      return apiError(c, 400, 'INVALID_TODO_INPUT', `无效的 todo 操作参数：${validation.error}`)
    }

    const { phases: currentPhases, run } = await loadPhases(ctx, sessionId)

    const todoCtx = makeTodoCtx(currentPhases, c.req.raw.signal)
    const result = await todoTool.execute(body, todoCtx)

    const updatedPhases = todoCtx.todoState.get() as TodoPhase[]

    if (result._tag === 'success' && body.op !== 'view') {
      const toolMessageId = generateId()
      const toolResultContent: MessageContent = {
        _tag: 'tool_result',
        id: toolMessageId,
        tool: 'todo',
        output: {
          _tag: 'success' as const,
          output: result.output,
          metadata: result.metadata,
        },
      }
      const toolCallContent: MessageContent = {
        _tag: 'tool_call',
        id: toolMessageId,
        tool: 'todo',
        input: body,
      }

      await appendMessage(ctx.db, sessionId, {
        role: 'tool',
        content: [toolCallContent, toolResultContent],
      })

      if (run) {
        run.state.todoPhases = updatedPhases
        const summary = formatSummary(updatedPhases, [], true)
        run.state.steeringQueue.push(
          `<todo-state-external>\nA todo change was made externally (via UI).\n${summary}\n</todo-state-external>`,
        )
      }
    }

    return c.json({
      phases: updatedPhases,
      output:
        result._tag === 'success'
          ? result.output
          : result._tag === 'error'
            ? result.error
            : result._tag === 'permission_required'
              ? result.reason
              : 'truncated',
    })
  })

  return app
}

export { createTodoRoute }
