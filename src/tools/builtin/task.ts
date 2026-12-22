import type {
  SubAgentRequest,
  SubAgentResult,
  TaskItem,
  ToolDef,
  ToolResult,
} from '../../shared/types/tool.js'

type SingleTaskInput = {
  subagent_type?: string
  prompt: string
  description?: string
  model?: string
  background?: boolean
}

type BatchTaskInput = {
  subagent_type: string
  context: string
  tasks: TaskItem[]
}

type TaskInput = SingleTaskInput | BatchTaskInput

function resolveAgentType(v: unknown): string {
  return typeof v === 'string' && v.length > 0 ? v : 'general'
}

function optionalStrField<K extends string>(key: K, value: unknown): { [P in K]?: string } {
  return typeof value === 'string' && value.length > 0
    ? ({ [key]: value } as { [P in K]?: string })
    : {}
}

export const taskTool: ToolDef = {
  name: 'task',
  description:
    'Launch specialized sub-agents to handle delegated tasks. Specify subagent_type to select a specialist (e.g. researcher for read-only investigation, coder for implementation, reviewer for code review). Launch multiple agents concurrently by using the batch form with tasks[]. The sub-agent runs in an isolated session with its own context. When done, the sub-agent returns its result via the yield tool.',
  parameters: {
    type: 'object',
    properties: {
      subagent_type: {
        type: 'string',
        description:
          "The specialist agent type (e.g. researcher, coder, reviewer). Defaults to 'general'.",
      },
      description: { type: 'string', description: 'Short label for the task (display only).' },
      prompt: { type: 'string', description: 'Self-contained assignment (single-task mode).' },
      model: { type: 'string', description: 'Optional model override.' },
      background: { type: 'boolean', description: 'Run in background (default false).' },
      context: { type: 'string', description: 'Shared context (batch mode).' },
      tasks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string' },
            role: { type: 'string', description: 'Specialist role for this sub-task.' },
            assignment: { type: 'string' },
          },
          required: ['assignment'],
        },
        description: 'Parallel sub-tasks (batch mode).',
      },
    },
    anyOf: [{ required: ['prompt'] }, { required: ['context', 'tasks'] }],
  },
  permission: 'auto',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const runOne = ctx.runSubAgent
    const runBatch = ctx.runSubAgents
    if (!runOne && !runBatch) {
      return {
        _tag: 'error',
        error: 'task tool unavailable: no sub-agent runner is wired into this context',
      }
    }

    const inp = input as TaskInput

    const tasksInput: unknown = 'tasks' in inp ? inp.tasks : undefined
    if (tasksInput !== undefined && !Array.isArray(tasksInput)) {
      return {
        _tag: 'error',
        error: 'task: tasks must be an array of { assignment, description?, role? }',
      }
    }
    const batchTasks: TaskItem[] = Array.isArray(tasksInput) ? (tasksInput as TaskItem[]) : []
    for (let i = 0; i < batchTasks.length; i++) {
      const item = batchTasks[i] as { assignment?: unknown } | null | undefined
      if (
        item === null ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        typeof item.assignment !== 'string' ||
        item.assignment.trim().length === 0
      ) {
        return {
          _tag: 'error',
          error: `task: tasks[${i}] is missing a non-empty string "assignment" (the sub-agent prompt). Expected batch item shape: { assignment, description?, role? }`,
        }
      }
    }

    if ('tasks' in inp && batchTasks.length > 0) {
      const agentType = resolveAgentType(inp.subagent_type)
      const requests: SubAgentRequest[] = batchTasks.map((item) => ({
        agentType,
        prompt: item.assignment,
        ...optionalStrField('description', item.description),
        ...optionalStrField('role', item.role),
        ...optionalStrField('context', inp.context),
      }))
      const results: SubAgentResult[] = []
      if (runBatch) {
        results.push(...(await runBatch(requests)))
      } else if (runOne) {
        for (const req of requests) results.push(await runOne(req))
      }
      const label = (i: number): string => inp.tasks[i]?.description ?? inp.tasks[i]?.role ?? 'task'
      const completed: string[] = []
      const failures: string[] = []
      const subtasks: Array<{ index: number; status: 'completed' | 'failed' | 'running' }> = []
      results.forEach((res, i) => {
        if (res._tag === 'error') {
          failures.push(`[${label(i)}] ${res.error}`)
          subtasks.push({ index: i, status: 'failed' })
          return
        }
        if (res._tag === 'running') {
          completed.push(`[${label(i)}] background started (jobId: ${res.jobId})`)
          subtasks.push({ index: i, status: 'running' })
          return
        }
        completed.push(`[${label(i)}] ${res.output}`)
        subtasks.push({ index: i, status: 'completed' })
      })
      if (failures.length > 0) {
        return {
          _tag: 'error',
          error:
            `Sub-agent failed: ${failures.join('; ')}` +
            (completed.length > 0 ? `\n\nCompleted:\n${completed.join('\n\n')}` : ''),
          metadata: { subtasks },
        }
      }
      return { _tag: 'success', output: completed.join('\n\n'), metadata: { subtasks } }
    }

    const single = inp as SingleTaskInput
    if (typeof single.prompt !== 'string' || single.prompt.trim().length === 0) {
      return {
        _tag: 'error',
        error:
          'task: prompt must be a non-empty string (single mode) — for batch mode provide context + tasks[] where every item has a non-empty "assignment"',
      }
    }
    const agentType = resolveAgentType(single.subagent_type)
    const req: SubAgentRequest = {
      agentType,
      prompt: single.prompt,
      ...optionalStrField('description', single.description),
      ...optionalStrField('model', single.model),
      ...(single.background === true ? { background: true } : {}),
    }
    if (!runOne) {
      return {
        _tag: 'error',
        error:
          'task tool unavailable: single-task mode requires a sub-agent runner (ctx.runSubAgent)',
      }
    }
    const result = await runOne(req)
    if (result._tag === 'error') {
      return { _tag: 'error', error: `Sub-agent failed: ${result.error}` }
    }
    if (result._tag === 'running') {
      return {
        _tag: 'success',
        output: `Background task started (jobId: ${result.jobId}). You will be notified on completion.`,
        metadata: { sessionId: result.sessionId, background: true, jobId: result.jobId },
      }
    }
    return {
      _tag: 'success',
      output: result.output,
      metadata: { sessionId: result.sessionId, ...(result.data ? { data: result.data } : {}) },
    }
  },
}
