import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'

export const yieldTool: ToolDef = {
  name: 'yield',
  description:
    'Submit your final structured result. This is the ONLY way to return a result from a sub-agent task. Call this once when your work is complete.',
  parameters: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        description:
          'Your structured result. Must match the outputSchema if the agent declared one.',
      },
      type: {
        type: 'string',
        description: 'Optional section label for incremental yields.',
      },
      status: {
        type: 'string',
        enum: ['success', 'aborted'],
        description: 'Outcome status. Use "aborted" if blocked.',
      },
      error: {
        type: 'string',
        description: 'If blocked (status=aborted), describe what you tried and the exact blocker.',
      },
    },
    required: ['data'],
  },
  permission: 'auto',
  execute: async (input: unknown, ctx): Promise<ToolResult> => {
    const { data } = input as { data: unknown }
    try {
      ctx.collectYield?.(data)
    } catch (error) {
      return { _tag: 'error', error: errorMessage(error) }
    }
    return { _tag: 'success', output: 'Result submitted.' }
  },
}
