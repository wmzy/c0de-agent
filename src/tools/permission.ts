import { randomUUID } from 'node:crypto'
import { planModeDenial } from '../shared/permissions.js'
import type { ToolContext, ToolDef } from '../shared/types/tool.js'
import type { PermissionChecker, PermissionResult } from './types.js'

type PermissionConfig = {
  alwaysAllow?: string[]
  alwaysDeny?: string[]
}

function checkPermission(tool: ToolDef, input: unknown, ctx?: ToolContext): PermissionResult {
  if (ctx?.sessionMode?.() === 'plan') {
    const denial = planModeDenial(tool.name, input)
    if (denial) return { _tag: 'deny', reason: denial }
  }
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
  check: async (tool: ToolDef, input: unknown, ctx: ToolContext): Promise<PermissionResult> => {
    return checkPermission(tool, input, ctx)
  },
  confirm: (_toolCallId: string, _approved: boolean) => {},
}

export function createPermissionChecker(config: PermissionConfig): PermissionChecker {
  const allowSet = new Set(config.alwaysAllow ?? [])
  const denySet = new Set(config.alwaysDeny ?? [])

  return {
    check: async (tool: ToolDef, input: unknown, ctx: ToolContext): Promise<PermissionResult> => {
      if (denySet.has(tool.name)) {
        return { _tag: 'deny', reason: `Tool "${tool.name}" is disabled by configuration` }
      }
      if (ctx?.sessionMode?.() === 'plan') {
        const denial = planModeDenial(tool.name, input)
        if (denial) return { _tag: 'deny', reason: denial }
      }
      if (allowSet.has(tool.name)) {
        return { _tag: 'allow' }
      }
      return checkPermission(tool, input, ctx)
    },
    confirm: (_toolCallId: string, _approved: boolean) => {},
  }
}
