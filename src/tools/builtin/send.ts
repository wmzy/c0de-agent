import type { ToolDef, ToolResult } from '../../shared/types/tool.js'

export const sendTool: ToolDef = {
  name: 'send',
  description:
    'Send a steering message to another running agent (a sub-agent sessionId from a task tool result, or a sibling/main session id). The message is merged into the target agent context at its next turn boundary — it does not interrupt the current turn. Use it to course-correct a running sub-agent without aborting it.',
  parameters: {
    type: 'object',
    properties: {
      sessionId: {
        type: 'string',
        description: 'Target session id (from the task tool result sessionId field).',
      },
      message: { type: 'string', description: 'Message to deliver to the target agent.' },
    },
    required: ['sessionId', 'message'],
  },
  permission: 'auto',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { sessionId, message } = input as { sessionId: string; message: string }
    if (!ctx.steerAgent) {
      return { _tag: 'error', error: 'send: not available in this host (no run registry)' }
    }
    if (!sessionId || !message.trim()) {
      return { _tag: 'error', error: 'send: sessionId and non-empty message are required' }
    }
    const res = ctx.steerAgent(sessionId, message)
    if (!res.delivered) {
      return {
        _tag: 'error',
        error: `send: ${res.detail}`,
      }
    }
    return {
      _tag: 'success',
      output: `Delivered to ${sessionId}: message queued (applies at its next turn boundary). ${res.detail}`,
    }
  },
}
