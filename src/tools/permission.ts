import { randomUUID } from 'node:crypto'
import type { ToolContext, ToolDef } from '../shared/types/tool.js'
import type { PermissionChecker, PermissionResult } from './types.js'

type PermissionConfig = {
  alwaysAllow?: string[]
  alwaysDeny?: string[]
}

function checkPermission(tool: ToolDef, _input: unknown): PermissionResult {
  switch (tool.permission) {
    case 'auto':
      return { _tag: 'allow' }
    case 'deny':
      return { _tag: 'deny', reason: `Tool "${tool.name}" is disabled` }
    case 'ask':
      return {
        _tag: 'ask',
        reason: `Tool "${tool.name}" requires confirmation`,
        toolCallId: randomUUID(),
      }
  }
}

export const autoAllowChecker: PermissionChecker = {
  check: async (_tool: ToolDef, _input: unknown, _ctx: ToolContext): Promise<PermissionResult> => {
    return checkPermission(_tool, _input)
  },
  confirm: (_toolCallId: string, _approved: boolean) => {},
}

export function createPermissionChecker(config: PermissionConfig): PermissionChecker {
  const allowSet = new Set(config.alwaysAllow ?? [])
  const denySet = new Set(config.alwaysDeny ?? [])

  return {
    check: async (tool: ToolDef, _input: unknown, _ctx: ToolContext): Promise<PermissionResult> => {
      if (denySet.has(tool.name)) {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is disabled by configuration` }
      }
      if (allowSet.has(tool.name)) {
        return { _tag: 'allow' }
      }
      return checkPermission(tool, _input)
    },
    confirm: (_toolCallId: string, _approved: boolean) => {},
  }
}
