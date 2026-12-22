import type { JSONSchema } from '../../shared/types/base.js'
import type { ToolDef, ToolResult } from '../../shared/types/tool.js'
import { errorMessage } from '../../shared/utils/string.js'
import { validateInput } from '../validate.js'

const MAX_SCHEMA_RETRIES = 3

function createYieldTool(outputSchema?: JSONSchema): ToolDef {
  const dataSchema: JSONSchema = outputSchema ?? {
    type: 'object',
    description: 'Your structured result. Must match the outputSchema if the agent declared one.',
  }
  const schemaHint =
    outputSchema !== undefined
      ? ` Your data object MUST satisfy this JSON schema: ${JSON.stringify(outputSchema)}. Invalid yields return a tool error so you can fix and retry (max ${MAX_SCHEMA_RETRIES} retries).`
      : ''
  let schemaFailures = 0
  return {
    name: 'yield',
    description: `Submit your final structured result. This is the ONLY way to return a result from a sub-agent task. Call this once when your work is complete.${schemaHint}`,
    parameters: {
      type: 'object',
      properties: {
        data: dataSchema,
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
          description:
            'If blocked (status=aborted), describe what you tried and the exact blocker.',
        },
      },
      required: ['data'],
    },
    permission: 'auto',
    execute: async (input: unknown, ctx): Promise<ToolResult> => {
      const { data } = input as { data: unknown }
      if (outputSchema !== undefined) {
        const result = validateInput(outputSchema, data)
        if (!result.valid) {
          schemaFailures += 1
          if (schemaFailures > MAX_SCHEMA_RETRIES) {
            return {
              _tag: 'error',
              error: `yield data does not match the agent's outputSchema after ${MAX_SCHEMA_RETRIES} retries: ${result.error}`,
            }
          }
          return {
            _tag: 'error',
            error: `yield data does not match the agent's outputSchema: ${result.error}. Call yield again with data that satisfies the schema (retry ${schemaFailures}/${MAX_SCHEMA_RETRIES}).`,
          }
        }
        schemaFailures = 0
      }
      try {
        ctx.collectYield?.(data)
      } catch (error) {
        return { _tag: 'error', error: errorMessage(error) }
      }
      return { _tag: 'success', output: 'Result submitted.' }
    },
  }
}

const yieldTool = createYieldTool()

export { createYieldTool, MAX_SCHEMA_RETRIES, yieldTool }
