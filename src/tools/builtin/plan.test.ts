import { describe, expect, it, vi } from 'vitest'
import type { SessionMode } from '../../shared/permissions.js'
import type { ToolContext, ToolDef } from '../../shared/types/tool.js'
import { autoAllowChecker } from '../permission.js'
import { bashTool } from './bash.js'
import { bashJobTool } from './bash-job.js'
import { kanbanTool } from './kanban.js'
import { proposePlanTool } from './plan.js'
import { readTool } from './read.js'
import { taskTool } from './task.js'
import { writeTool } from './write.js'

function makeCtx(
  sessionMode: () => SessionMode,
  approvePlan?: (sessionId: string, plan: string) => Promise<void> | void,
): ToolContext {
  return {
    cwd: '/tmp',
    session: { id: 's1', cwd: '/tmp' },
    abort: new AbortController().signal,
    sessionMode,
    ...(approvePlan ? { approvePlan } : {}),
  }
}

describe('plan mode permission gate', () => {
  it('denies mutation tools and allows read-only tools plus propose_plan approval', async () => {
    const ctx = makeCtx(() => 'plan')
    const denied: Array<[ToolDef, unknown]> = [
      [writeTool, { path: '/tmp/x', content: 'x' }],
      [bashTool, { command: 'echo hi' }],
      [taskTool, { prompt: 'do work' }],
      [kanbanTool, { action: 'list' }],
    ]
    for (const [tool, input] of denied) {
      const res = await autoAllowChecker.check(tool, input, ctx)
      expect(res._tag).toBe('deny')
      if (res._tag === 'deny') expect(res.reason).toContain('Plan 模式')
    }
    expect((await autoAllowChecker.check(readTool, { path: '/tmp/x' }, ctx))._tag).toBe('allow')
    const ask = await autoAllowChecker.check(proposePlanTool, { plan: 'p' }, ctx)
    expect(ask._tag).toBe('ask')
    expect((await autoAllowChecker.check(bashJobTool, { op: 'list' }, ctx))._tag).toBe('allow')
    expect((await autoAllowChecker.check(bashJobTool, { op: 'kill', jobId: 'j' }, ctx))._tag).toBe(
      'deny',
    )
  })

  it('plan mode does not override an explicit deny rule or deny-permission tool', async () => {
    const ctx = makeCtx(() => 'plan')
    const deniedTool: ToolDef = { ...readTool, name: 'danger', permission: 'deny' }
    const res = await autoAllowChecker.check(deniedTool, {}, ctx)
    expect(res._tag).toBe('deny')
  })
})

describe('proposePlanTool', () => {
  it('trims the plan, invokes approvePlan and reports success', async () => {
    const approvePlan = vi.fn(async () => {})
    const ctx = makeCtx(() => 'plan', approvePlan)
    const res = await proposePlanTool.execute({ plan: '  1. edit a.ts\n2. test  ' }, ctx)
    expect(approvePlan).toHaveBeenCalledWith('s1', '1. edit a.ts\n2. test')
    expect(res._tag).toBe('success')
    if (res._tag === 'success') expect(res.metadata).toEqual({ planApproved: true })
  })

  it('approval callback switching to normal mode unblocks mutation tools', async () => {
    let mode: SessionMode = 'plan'
    const approvePlan = vi.fn(async () => {
      mode = 'normal'
    })
    const ctx = makeCtx(() => mode, approvePlan)
    expect(
      (await autoAllowChecker.check(writeTool, { path: '/tmp/x', content: 'x' }, ctx))._tag,
    ).toBe('deny')
    const res = await proposePlanTool.execute({ plan: 'go' }, ctx)
    expect(res._tag).toBe('success')
    expect(mode).toBe('normal')
    expect(
      (await autoAllowChecker.check(writeTool, { path: '/tmp/x', content: 'x' }, ctx))._tag,
    ).toBe('ask')
  })

  it('rejects an empty plan and runtimes without approvePlan', async () => {
    const empty = await proposePlanTool.execute(
      { plan: '   ' },
      makeCtx(() => 'plan', vi.fn()),
    )
    expect(empty._tag).toBe('error')
    const unavailable = await proposePlanTool.execute(
      { plan: 'valid' },
      makeCtx(() => 'plan'),
    )
    expect(unavailable._tag).toBe('error')
    if (unavailable._tag === 'error') expect(unavailable.error).toContain('not available')
  })
})
