import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import type { LoadToolsInput } from '../types.js'

const loadToolsTool: ToolDef = {
  name: 'load_tools',
  description:
    'Load the full schemas of one or more discoverable tools so you can call them in subsequent turns. Pass the exact tool names listed under Discoverable Tools.',
  permission: 'auto',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['names'],
    properties: {
      names: {
        type: 'array',
        minItems: 1,
        items: { type: 'string' },
        description: 'Discoverable tool names to load.',
      },
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const { names } = input as LoadToolsInput
    const clean = [...new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))]
    if (clean.length === 0) {
      return { _tag: 'error', error: 'load_tools: names must contain at least one tool name' }
    }
    if (!ctx.loadToolSchemas) {
      return { _tag: 'error', error: 'load_tools is not available in this runtime' }
    }
    const result = await ctx.loadToolSchemas(clean)
    if (result.loaded.length === 0 && result.alreadyResident.length === 0) {
      return {
        _tag: 'error',
        error: `load_tools: no matching discoverable tools (${result.unknown.join(', ') || clean.join(', ')})`,
      }
    }
    return {
      _tag: 'success',
      output: JSON.stringify(result, null, 2),
      metadata: { loaded: result.loaded },
    }
  },
}

export { loadToolsTool }
