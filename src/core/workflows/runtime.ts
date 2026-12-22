import { clampTimerDelay, MAX_TIMER_MS } from '../../shared/timer.js'
import { errorMessage } from '../../shared/utils/string.js'
import type { AgentDependencies, AgentState, CommandResult } from '../types.js'
import { buildWorkflowContext } from './context.js'
import type { WorkflowRegistry } from './registry.js'
import type { WorkflowEntry } from './types.js'

class WorkflowTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkflowTimeoutError'
  }
}

function createTimeoutPromise(timeoutMs: number, timeoutSeconds: number): Promise<never> {
  return new Promise((_, reject) => {
    const timer = setTimeout(
      () => reject(new WorkflowTimeoutError(`timed out after ${timeoutSeconds}s`)),
      timeoutMs,
    )
    if (typeof timer === 'object' && 'unref' in timer) timer.unref()
  })
}

function workflowSessionTitle(name: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `workflow:${name} ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
}

type ExecuteWorkflowOpts = {
  registry: WorkflowRegistry
  name: string
  args: string
  deps: AgentDependencies
  parent: AgentState
  entry?: WorkflowEntry
  onProgress?: (message: string, detail?: unknown) => void
}

async function executeWorkflow(opts: ExecuteWorkflowOpts): Promise<CommandResult> {
  const { registry, name, args, deps, parent, onProgress, entry: resolvedEntry } = opts

  const entry = resolvedEntry ?? registry.get(name)
  if (!entry) {
    const available = registry
      .list()
      .map((e) => e.meta.name)
      .join(', ')
    return {
      _tag: 'error',
      message: `Unknown workflow: "${name}". Available: ${available || '(none)'}`,
    }
  }

  const ctx = buildWorkflowContext({
    deps,
    parent,
    args,
    onProgress: onProgress ?? (() => {}),
  })

  const { timeout } = entry.meta
  const timeoutSpec =
    typeof timeout === 'number' && timeout > 0
      ? { seconds: timeout, ms: clampTimerDelay(timeout * 1000, MAX_TIMER_MS, 1) }
      : null

  try {
    const execPromise = entry.execute(ctx)
    const result = timeoutSpec
      ? await Promise.race([execPromise, createTimeoutPromise(timeoutSpec.ms, timeoutSpec.seconds)])
      : await execPromise
    return {
      _tag: 'text',
      text: result.output ?? 'Workflow completed (no output).',
    }
  } catch (e) {
    if (e instanceof WorkflowTimeoutError) {
      const { abortAgent } = await import('../agent.js')
      abortAgent(parent)
      return {
        _tag: 'error',
        message: `Workflow "${name}" timed out after ${timeoutSpec?.seconds}s（执行已中止）`,
      }
    }
    return {
      _tag: 'error',
      message: `Workflow "${name}" failed: ${errorMessage(e)}`,
    }
  }
}

export { executeWorkflow, workflowSessionTitle }
