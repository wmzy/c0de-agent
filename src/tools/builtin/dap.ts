import { createDebugSessionManager, type DebugSpawn } from '../../dap/session.js'
import type { Breakpoint, DAPConfig, DebugStartInput } from '../../dap/types.js'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { fail, run } from './tool-result.js'

const manager = createDebugSessionManager()

const debugStartTool: ToolDef = {
  name: 'debug_start',
  description:
    'Start a debug session by launching a debug adapter and the target program. Returns { sessionId, threadId }. Other debug_* tools take the sessionId.',
  parameters: {
    type: 'object',
    properties: {
      adapter: { type: 'string', description: 'Debug adapter id, e.g. "node", "python".' },
      program: { type: 'string', description: 'Path to the program to debug.' },
      args: { type: 'array', items: { type: 'string' }, description: 'Program arguments.' },
      cwd: { type: 'string', description: 'Working directory for the program.' },
      stopOnEntry: { type: 'boolean', description: 'Break on entry (default false).' },
    },
    required: ['adapter', 'program'],
  },
  permission: 'ask',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    if (!ctx.debugSpawn) {
      return fail('debug_start unavailable: no debug adapter spawn is wired into this context')
    }
    const i = input as DebugStartInput
    const config: DAPConfig = {
      adapter: i.adapter,
      program: i.program,
      args: i.args,
      cwd: i.cwd,
      launchArgs: { stopOnEntry: i.stopOnEntry ?? false },
    }
    const spawn = ctx.debugSpawn as DebugSpawn
    return run('debug_start', () => manager.start(spawn, config))
  },
}

const debugBreakpointTool: ToolDef = {
  name: 'debug_breakpoint',
  description: 'Set a breakpoint at a file:line (optional condition).',
  parameters: {
    type: 'object',
    properties: {
      sessionId: { type: 'string' },
      file: { type: 'string' },
      line: { type: 'number' },
      condition: { type: 'string', description: 'Optional hit condition expression.' },
    },
    required: ['sessionId', 'file', 'line'],
  },
  permission: 'auto',
  execute: async (input: unknown): Promise<ToolResult> => {
    const { sessionId, file, line, condition } = input as {
      sessionId: string
      file: string
      line: number
      condition?: string
    }
    const bp: Breakpoint = { file, line, ...(condition ? { condition } : {}) }
    return run('debug_breakpoint', () => manager.setBreakpoint(sessionId, bp))
  },
}

const debugContinueTool: ToolDef = {
  name: 'debug_continue',
  description: 'Continue execution of the given thread until the next stop.',
  parameters: {
    type: 'object',
    properties: { sessionId: { type: 'string' }, threadId: { type: 'number' } },
    required: ['sessionId', 'threadId'],
  },
  permission: 'auto',
  execute: async (input: unknown): Promise<ToolResult> => {
    const { sessionId, threadId } = input as { sessionId: string; threadId: number }
    return run('debug_continue', () => manager.continue(sessionId, threadId))
  },
}

const debugStepTool: ToolDef = {
  name: 'debug_step',
  description: 'Step execution: kind = "over" | "in" | "out".',
  parameters: {
    type: 'object',
    properties: {
      sessionId: { type: 'string' },
      threadId: { type: 'number' },
      kind: { type: 'string', enum: ['over', 'in', 'out'] },
    },
    required: ['sessionId', 'threadId', 'kind'],
  },
  permission: 'auto',
  execute: async (input: unknown): Promise<ToolResult> => {
    const { sessionId, threadId, kind } = input as {
      sessionId: string
      threadId: number
      kind: 'over' | 'in' | 'out'
    }
    return run('debug_step', () => manager.step(sessionId, threadId, kind))
  },
}

const debugStackTool: ToolDef = {
  name: 'debug_stack',
  description: 'Get the stack trace of a thread. Returns StackFrame[].',
  parameters: {
    type: 'object',
    properties: { sessionId: { type: 'string' }, threadId: { type: 'number' } },
    required: ['sessionId', 'threadId'],
  },
  permission: 'auto',
  execute: async (input: unknown): Promise<ToolResult> => {
    const { sessionId, threadId } = input as { sessionId: string; threadId: number }
    return run('debug_stack', () => manager.stack(sessionId, threadId))
  },
}

const debugVarsTool: ToolDef = {
  name: 'debug_vars',
  description:
    'Get variables visible in a stack frame (frameId from debug_stack). Returns Variable[].',
  parameters: {
    type: 'object',
    properties: { sessionId: { type: 'string' }, frameId: { type: 'number' } },
    required: ['sessionId', 'frameId'],
  },
  permission: 'auto',
  execute: async (input: unknown): Promise<ToolResult> => {
    const { sessionId, frameId } = input as { sessionId: string; frameId: number }
    return run('debug_vars', () => manager.variables(sessionId, frameId))
  },
}

const debugEvalTool: ToolDef = {
  name: 'debug_eval',
  description: 'Evaluate an expression in the context of a stack frame. Returns the result string.',
  parameters: {
    type: 'object',
    properties: {
      sessionId: { type: 'string' },
      frameId: { type: 'number' },
      expression: { type: 'string' },
    },
    required: ['sessionId', 'frameId', 'expression'],
  },
  permission: 'auto',
  execute: async (input: unknown): Promise<ToolResult> => {
    const { sessionId, frameId, expression } = input as {
      sessionId: string
      frameId: number
      expression: string
    }
    return run('debug_eval', () => manager.evaluate(sessionId, frameId, expression))
  },
}

const debugStopTool: ToolDef = {
  name: 'debug_stop',
  description: 'Stop the debug session and disconnect the adapter.',
  parameters: {
    type: 'object',
    properties: { sessionId: { type: 'string' } },
    required: ['sessionId'],
  },
  permission: 'auto',
  execute: async (input: unknown): Promise<ToolResult> => {
    const { sessionId } = input as { sessionId: string }
    return run('debug_stop', async () => {
      await manager.stop(sessionId)
      return `debug session ${sessionId} stopped`
    })
  },
}

const dapTools: ToolDef[] = [
  debugStartTool,
  debugBreakpointTool,
  debugContinueTool,
  debugStepTool,
  debugStackTool,
  debugVarsTool,
  debugEvalTool,
  debugStopTool,
].map((tool) => ({ ...tool, discoverable: true }))

export {
  dapTools,
  debugBreakpointTool,
  debugContinueTool,
  debugEvalTool,
  debugStackTool,
  debugStartTool,
  debugStepTool,
  debugStopTool,
  debugVarsTool,
}
