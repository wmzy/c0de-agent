import { getEventListeners } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { PermissionRule } from '../../shared/types/config.js'
import type { ToolContext, ToolDef } from '../../shared/types/tool.js'
import { createInteractivePermissionChecker } from './interactive.js'
import { createPermissionStore, DEFAULT_PERMISSION_TIMEOUT_MS } from './store.js'

const autoTool: ToolDef = {
  name: 'read',
  description: 'read file',
  parameters: { type: 'object', properties: {} },
  permission: 'auto',
  execute: async () => ({ _tag: 'success', output: '' }),
}

const askTool: ToolDef = {
  name: 'write',
  description: 'write file',
  parameters: { type: 'object', properties: {} },
  permission: 'ask',
  execute: async () => ({ _tag: 'success', output: '' }),
}

const denyTool: ToolDef = {
  name: 'danger',
  description: 'dangerous',
  parameters: { type: 'object', properties: {} },
  permission: 'deny',
  execute: async () => ({ _tag: 'success', output: '' }),
}

const ctx: ToolContext = {
  cwd: '/tmp',
  session: { id: 's1', cwd: '/tmp' },
  abort: new AbortController().signal,
}

function makeChecker(
  opts: {
    alwaysAllow?: string[]
    alwaysDeny?: string[]
    rules?: PermissionRule[]
    getMode?: () => 'default' | 'auto'
    getSessionMode?: () => 'normal' | 'plan'
    timeoutMs?: number
    onPermissionRequired?: (req: {
      toolCallId: string
      tool: string
      input: unknown
    }) => void | Promise<void>
    onPermissionTimeout?: (req: { toolCallId: string; tool: string; input: unknown }) => void
    onPermissionExpired?: (req: { toolCallId: string; tool: string; input: unknown }) => void
  } = {},
) {
  const { timeoutMs, ...checkerOpts } = opts
  return createInteractivePermissionChecker(
    createPermissionStore(timeoutMs !== undefined ? { timeoutMs } : {}),
    checkerOpts,
  )
}

describe('InteractivePermissionChecker', () => {
  it('auto 权限工具直接 allow', async () => {
    const checker = makeChecker()
    const result = await checker.check(autoTool, {}, ctx)
    expect(result._tag).toBe('allow')
  })

  it('deny 权限工具直接 deny', async () => {
    const checker = makeChecker()
    const result = await checker.check(denyTool, {}, ctx)
    expect(result._tag).toBe('deny')
  })

  it('Plan 模式拒绝写工具与 bash（即使 auto 模式或 alwaysAllow），放行只读工具', async () => {
    const checker = makeChecker({
      alwaysAllow: ['write'],
      getMode: () => 'auto',
      getSessionMode: () => 'plan',
    })
    const write = await checker.check(askTool, { path: 'a.ts' }, ctx)
    expect(write._tag).toBe('deny')
    if (write._tag === 'deny') expect(write.reason).toContain('Plan 模式')
    const bashTool: ToolDef = { ...autoTool, name: 'bash' }
    expect((await checker.check(bashTool, { command: 'rm -rf /' }, ctx))._tag).toBe('deny')
    expect((await checker.check(autoTool, {}, ctx))._tag).toBe('allow')
  })

  it('Plan 模式下 propose_plan 仍进入用户审批流程', async () => {
    const captured: { req?: { toolCallId: string; tool: string } } = {}
    const checker = makeChecker({
      getSessionMode: () => 'plan',
      onPermissionRequired: (req) => {
        captured.req = req
      },
    })
    const proposePlan: ToolDef = { ...askTool, name: 'propose_plan' }
    const checkPromise = checker.check(proposePlan, { plan: 'steps' }, ctx)
    await Promise.resolve()
    expect(captured.req?.tool).toBe('propose_plan')
    checker.confirm(captured.req?.toolCallId ?? '', true)
    await expect(checkPromise).resolves.toEqual({ _tag: 'allow' })
  })

  it('alwaysAllow 列表中的工具直接 allow（即使 permission=ask）', async () => {
    const checker = makeChecker({ alwaysAllow: ['write'] })
    const result = await checker.check(askTool, {}, ctx)
    expect(result._tag).toBe('allow')
  })

  it('alwaysDeny 列表中的工具直接 deny', async () => {
    const checker = makeChecker({ alwaysDeny: ['read'] })
    const result = await checker.check(autoTool, {}, ctx)
    expect(result._tag).toBe('deny')
  })

  it('ask 权限工具触发 onPermissionRequired 回调并阻塞', async () => {
    let calledWith: { toolCallId: string; tool: string; input: unknown } | null = null
    const checker = makeChecker({
      onPermissionRequired: (req) => {
        calledWith = req
      },
    })

    const checkPromise = checker.check(askTool, { path: 'test.txt' }, ctx)

    await Promise.resolve()
    expect(calledWith).not.toBeNull()
    const req = calledWith as unknown as { toolCallId: string; tool: string; input: unknown }
    expect(req.tool).toBe('write')
    expect(req.input).toEqual({ path: 'test.txt' })
    expect(checker.hasPending(req.toolCallId)).toBe(true)
    expect(checker.pendingCount()).toBe(1)

    const confirmed = checker.confirm(req.toolCallId, true)
    expect(confirmed).toBe(true)

    const result = await checkPromise
    expect(result._tag).toBe('allow')
    expect(checker.pendingCount()).toBe(0)
  })

  it('confirm(approved=false) 返回 deny', async () => {
    let captured: string | null = null
    const checker = makeChecker({
      onPermissionRequired: (req) => {
        captured = req.toolCallId
      },
    })
    const checkPromise = checker.check(askTool, {}, ctx)
    await Promise.resolve()
    expect(captured).not.toBeNull()
    checker.confirm(captured as unknown as string, false)
    const result = await checkPromise
    expect(result._tag).toBe('deny')
    void checkPromise
  })

  it('confirm 不存在的 toolCallId 返回 false', () => {
    const checker = makeChecker()
    expect(checker.confirm('nonexistent', true)).toBe(false)
  })

  it('hasPending 对不存在的 id 返回 false', () => {
    const checker = makeChecker()
    expect(checker.hasPending('nope')).toBe(false)
  })

  it('store 独立于 checker 实例——checker 丢弃后 store 仍持有 pending', async () => {
    const store = createPermissionStore()
    let capturedId: string | null = null
    const checker = createInteractivePermissionChecker(store, {
      onPermissionRequired: (req) => {
        capturedId = req.toolCallId
      },
    })

    const checkPromise = checker.check(askTool, { path: 'orphan.txt' }, ctx)
    await Promise.resolve()
    expect(capturedId).not.toBeNull()

    const id = capturedId as unknown as string
    expect(store.has(id)).toBe(true)
    const ok = store.resolve(id, true)
    expect(ok).toBe(true)

    const result = await checkPromise
    expect(result._tag).toBe('allow')
    expect(store.size()).toBe(0)
  })

  it('getMode=auto 时 ask 工具直接 allow，不阻塞', async () => {
    let called = false
    const checker = makeChecker({
      getMode: () => 'auto',
      onPermissionRequired: () => {
        called = true
      },
    })
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('check 未在 auto 模式立即返回')), 1000),
    )
    const result = await Promise.race([checker.check(askTool, {}, ctx), timeout])
    expect(result._tag).toBe('allow')
    expect(called).toBe(false)
    expect(checker.pendingCount()).toBe(0)
  })

  it('getMode=auto 时 alwaysDeny 仍拒绝（安全边界）', async () => {
    const checker = makeChecker({
      getMode: () => 'auto',
      alwaysDeny: ['write'],
    })
    const result = await checker.check(askTool, {}, ctx)
    expect(result._tag).toBe('deny')
  })

  it('getMode=auto 时 deny 权限工具仍拒绝', async () => {
    const checker = makeChecker({ getMode: () => 'auto' })
    const result = await checker.check(denyTool, {}, ctx)
    expect(result._tag).toBe('deny')
  })

  it('getMode=default 时 ask 行为不变（仍阻塞确认）', async () => {
    let captured: string | null = null
    const checker = makeChecker({
      getMode: () => 'default',
      onPermissionRequired: (req) => {
        captured = req.toolCallId
      },
    })
    const checkPromise = checker.check(askTool, {}, ctx)
    await Promise.resolve()
    expect(captured).not.toBeNull()
    checker.confirm(captured as unknown as string, true)
    const result = await checkPromise
    expect(result._tag).toBe('allow')
  })

  it('ask 工具超时后自动 deny 并清理 store 条目（端到端）', async () => {
    vi.useFakeTimers()
    try {
      let captured: string | null = null
      const checker = makeChecker({
        timeoutMs: 1000,
        onPermissionRequired: (req) => {
          captured = req.toolCallId
        },
      })
      const checkPromise = checker.check(askTool, { path: 'a.txt' }, ctx)
      await Promise.resolve()
      expect(captured).not.toBeNull()
      const id = captured as unknown as string
      expect(checker.hasPending(id)).toBe(true)

      vi.advanceTimersByTime(1000)

      const result = await checkPromise
      expect(result._tag).toBe('deny')
      if (result._tag === 'deny') {
        expect(result.reason).toBe('Permission request timed out')
      }
      expect(checker.hasPending(id)).toBe(false)
      expect(checker.pendingCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('P2-9：带 onPermissionTimeout 时超时仅通知，pending 保持可确认（不重发消息）', async () => {
    vi.useFakeTimers()
    try {
      let captured: string | null = null
      const timedOut: Array<{ toolCallId: string }> = []
      const checker = makeChecker({
        timeoutMs: 1000,
        onPermissionRequired: (req) => {
          captured = req.toolCallId
        },
        onPermissionTimeout: (req) => {
          timedOut.push({ toolCallId: req.toolCallId })
        },
      })
      const checkPromise = checker.check(askTool, { path: 'a.txt' }, ctx)
      await Promise.resolve()
      const id = captured as unknown as string

      vi.advanceTimersByTime(1000)
      await Promise.resolve()
      expect(timedOut).toHaveLength(1)
      expect(checker.hasPending(id)).toBe(true)
      expect(checker.pendingCount()).toBe(1)

      expect(checker.confirm(id, true)).toBe(true)
      const result = await checkPromise
      expect(result._tag).toBe('allow')
      expect(checker.hasPending(id)).toBe(false)
      expect(checker.pendingCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('P0 双层超时：提示后宽限期内未响应 → 兜底自动拒绝并通知 onExpired', async () => {
    vi.useFakeTimers()
    try {
      let captured: string | null = null
      const timedOut: string[] = []
      const expired: string[] = []
      const checker = makeChecker({
        timeoutMs: 1000,
        onPermissionRequired: (req) => {
          captured = req.toolCallId
        },
        onPermissionTimeout: (req) => {
          timedOut.push(req.toolCallId)
        },
        onPermissionExpired: (req) => {
          expired.push(req.toolCallId)
        },
      })
      const checkPromise = checker.check(askTool, { path: 'a.txt' }, ctx)
      await Promise.resolve()
      const id = captured as unknown as string

      vi.advanceTimersByTime(1000)
      await Promise.resolve()
      expect(timedOut).toHaveLength(1)
      expect(expired).toHaveLength(0)
      expect(checker.hasPending(id)).toBe(true)

      vi.advanceTimersByTime(25 * 60 * 1000)
      await Promise.resolve()
      expect(expired).toHaveLength(1)
      expect(checker.hasPending(id)).toBe(false)
      expect(checker.pendingCount()).toBe(0)
      const result = await checkPromise
      expect(result._tag).toBe('deny')
    } finally {
      vi.useRealTimers()
    }
  })

  it('首层超时后 confirm 仍有效：宽限定时器被清理，推进时间不重复 resolve', async () => {
    vi.useFakeTimers()
    try {
      let captured: string | null = null
      const expired: string[] = []
      const checker = makeChecker({
        timeoutMs: 1000,
        onPermissionRequired: (req) => {
          captured = req.toolCallId
        },
        onPermissionTimeout: () => {},
        onPermissionExpired: (req) => {
          expired.push(req.toolCallId)
        },
      })
      const checkPromise = checker.check(askTool, { path: 'a.txt' }, ctx)
      await Promise.resolve()
      const id = captured as unknown as string

      vi.advanceTimersByTime(1000)
      await Promise.resolve()
      expect(checker.hasPending(id)).toBe(true)

      expect(checker.confirm(id, true)).toBe(true)
      const result = await checkPromise
      expect(result._tag).toBe('allow')

      vi.advanceTimersByTime(60 * 60 * 1000)
      await Promise.resolve()
      expect(expired).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('正常 confirm 后定时器被 clear：推进时间不重复 resolve', async () => {
    vi.useFakeTimers()
    try {
      let captured: string | null = null
      const checker = makeChecker({
        timeoutMs: 1000,
        onPermissionRequired: (req) => {
          captured = req.toolCallId
        },
      })
      const checkPromise = checker.check(askTool, {}, ctx)
      await Promise.resolve()
      const id = captured as unknown as string

      checker.confirm(id, true)
      const result = await checkPromise
      expect(result._tag).toBe('allow')

      vi.advanceTimersByTime(10_000)
      expect(checker.pendingCount()).toBe(0)
      expect(checker.hasPending(id)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('agent abort 时 pending 自动 deny 并清理（abort 联动）', async () => {
    const controller = new AbortController()
    const abortCtx: ToolContext = {
      cwd: '/tmp',
      session: { id: 's1', cwd: '/tmp' },
      abort: controller.signal,
    }
    let captured: string | null = null
    const checker = makeChecker({
      onPermissionRequired: (req) => {
        captured = req.toolCallId
      },
    })
    const checkPromise = checker.check(askTool, {}, abortCtx)
    await Promise.resolve()
    const id = captured as unknown as string
    expect(checker.hasPending(id)).toBe(true)

    controller.abort()

    const result = await checkPromise
    expect(result._tag).toBe('deny')
    expect(checker.hasPending(id)).toBe(false)
    expect(checker.pendingCount()).toBe(0)
  })
})

describe('InteractivePermissionChecker 的 abort 联动不泄漏监听器', () => {
  it('确认后 run 信号上不留 abort 监听器（多次权限请求不累积）', async () => {
    const controller = new AbortController()
    const runCtx: ToolContext = { ...ctx, abort: controller.signal }
    const ids: string[] = []
    const checker = makeChecker({
      onPermissionRequired: (req) => {
        ids.push(req.toolCallId)
      },
    })
    const before = getEventListeners(controller.signal, 'abort').length

    for (let i = 0; i < 3; i++) {
      const checkPromise = checker.check(askTool, { i }, runCtx)
      await vi.waitFor(() => expect(ids.length).toBe(i + 1))
      expect(checker.confirm(ids[i] as string, true)).toBe(true)
      await checkPromise
    }

    expect(getEventListeners(controller.signal, 'abort').length).toBe(before)
  })

  it('abort 联动仍然生效：pending 期间 abort → deny 且监听器清空', async () => {
    const controller = new AbortController()
    const runCtx: ToolContext = { ...ctx, abort: controller.signal }
    const ids: string[] = []
    const checker = makeChecker({
      onPermissionRequired: (req) => {
        ids.push(req.toolCallId)
      },
    })

    const checkPromise = checker.check(askTool, {}, runCtx)
    await vi.waitFor(() => expect(getEventListeners(controller.signal, 'abort').length).toBe(1))

    controller.abort()
    const result = await checkPromise
    expect(result._tag).toBe('deny')
    expect(checker.hasPending(ids[0] as string)).toBe(false)
    expect(getEventListeners(controller.signal, 'abort').length).toBe(0)
  })

  it('已 abort 的信号：直接 deny，不注册监听器', async () => {
    const controller = new AbortController()
    controller.abort()
    const runCtx: ToolContext = { ...ctx, abort: controller.signal }
    const checker = makeChecker()

    const result = await checker.check(askTool, {}, runCtx)
    expect(result._tag).toBe('deny')
    expect(getEventListeners(controller.signal, 'abort').length).toBe(0)
  })
})

describe('PermissionStore 超时', () => {
  it('超时后自动 deny 并清理条目（注册→不 confirm→推进时间）', () => {
    vi.useFakeTimers()
    try {
      const store = createPermissionStore({ timeoutMs: 1000 })
      const resolve = vi.fn()
      store.register('t2', {
        request: { toolCallId: 't2', tool: 'x', input: {} },
        resolve,
      })
      expect(store.has('t2')).toBe(true)

      vi.advanceTimersByTime(1000)

      expect(resolve).toHaveBeenCalledTimes(1)
      expect(resolve).toHaveBeenCalledWith({
        _tag: 'deny',
        reason: 'Permission request timed out',
      })
      expect(store.has('t2')).toBe(false)
      expect(store.size()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('confirm 后定时器被 clear：超时不再次 resolve（无泄漏）', () => {
    vi.useFakeTimers()
    try {
      const store = createPermissionStore({ timeoutMs: 1000 })
      const resolve = vi.fn()
      store.register('t1', {
        request: { toolCallId: 't1', tool: 'x', input: {} },
        resolve,
      })

      store.resolve('t1', true)
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(resolve).toHaveBeenCalledWith({ _tag: 'allow' })

      vi.advanceTimersByTime(5000)
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(store.has('t1')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('默认超时为 5 分钟（DEFAULT_PERMISSION_TIMEOUT_MS）', () => {
    expect(DEFAULT_PERMISSION_TIMEOUT_MS).toBe(5 * 60 * 1000)
  })

  it('clamps a huge timeoutMs to the 32-bit ceiling instead of denying instantly', () => {
    vi.useFakeTimers()
    try {
      const store = createPermissionStore({ timeoutMs: 30 * 24 * 60 * 60 * 1000 })
      const resolve = vi.fn()
      store.register('big-t', {
        request: { toolCallId: 'big-t', tool: 'x', input: {} },
        resolve,
      })
      vi.advanceTimersByTime(10_000)
      expect(resolve).not.toHaveBeenCalled()
      expect(store.has('big-t')).toBe(true)
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clamps a huge expireGraceMs instead of expiring right after the first timeout', () => {
    vi.useFakeTimers()
    try {
      const store = createPermissionStore({
        timeoutMs: 1000,
        expireGraceMs: 30 * 24 * 60 * 60 * 1000,
      })
      const resolve = vi.fn()
      const onTimeout = vi.fn()
      store.register('big-g', {
        request: { toolCallId: 'big-g', tool: 'x', input: {} },
        resolve,
        onTimeout,
      })
      vi.advanceTimersByTime(1000)
      expect(onTimeout).toHaveBeenCalledTimes(1)
      expect(resolve).not.toHaveBeenCalled()
      vi.advanceTimersByTime(60_000)
      expect(resolve).not.toHaveBeenCalled()
      expect(store.has('big-g')).toBe(true)
      store.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('dispose settle 所有 pending 为 deny 并清空', async () => {
    const store = createPermissionStore({ timeoutMs: 10_000 })
    const resolve1 = vi.fn()
    const resolve2 = vi.fn()
    store.register('p1', {
      request: { toolCallId: 'p1', tool: 'x', input: {} },
      resolve: resolve1,
    })
    store.register('p2', {
      request: { toolCallId: 'p2', tool: 'y', input: {} },
      resolve: resolve2,
    })
    expect(store.size()).toBe(2)

    store.dispose()

    expect(resolve1).toHaveBeenCalledTimes(1)
    expect(resolve1).toHaveBeenCalledWith({
      _tag: 'deny',
      reason: 'Server context disposed (hot reload)',
    })
    expect(resolve2).toHaveBeenCalledTimes(1)
    expect(resolve2).toHaveBeenCalledWith({
      _tag: 'deny',
      reason: 'Server context disposed (hot reload)',
    })
    expect(store.size()).toBe(0)
    expect(store.has('p1')).toBe(false)

    await new Promise((r) => setTimeout(r, 10))
    expect(resolve1).toHaveBeenCalledTimes(1)
    expect(resolve2).toHaveBeenCalledTimes(1)
  })
})

describe('createInteractivePermissionChecker — 参数级规则', () => {
  const bashTool: ToolDef = {
    name: 'bash',
    description: 'run shell command',
    parameters: { type: 'object', properties: {} },
    permission: 'ask',
    execute: async () => ({ _tag: 'success', output: '' }),
  }

  it('allow 规则命中 bash 命令前缀 → 直接放行（不进入待确认队列）', async () => {
    const checker = makeChecker({
      rules: [{ tool: 'bash', action: 'allow', commandPrefix: ['git status'] }],
    })
    const result = await checker.check(bashTool, { command: 'git status --short' }, ctx)
    expect(result).toEqual({ _tag: 'allow' })
    expect(checker.pendingCount()).toBe(0)
  })

  it('allow 规则不命中 → 仍阻塞在交互确认', async () => {
    let requiredId: string | undefined
    const checker = makeChecker({
      rules: [{ tool: 'bash', action: 'allow', commandPrefix: ['git status'] }],
      onPermissionRequired: (req) => {
        requiredId = req.toolCallId
      },
    })
    const pending = checker.check(bashTool, { command: 'curl https://evil' }, ctx)
    await vi.waitFor(() => expect(requiredId).toBeTruthy())
    expect(checker.pendingCount()).toBe(1)
    checker.confirm(requiredId as string, false)
    await expect(pending).resolves.toMatchObject({ _tag: 'deny' })
  })

  it('deny 规则压过 auto 工具与会话 auto 模式', async () => {
    const checker = makeChecker({
      rules: [{ tool: 'read', action: 'deny' }],
      getMode: () => 'auto',
    })
    const result = await checker.check(autoTool, {}, ctx)
    expect(result._tag).toBe('deny')
  })

  it('tool.permission=deny 优先于 allow 规则（工具级禁用不可被规则绕过）', async () => {
    const checker = makeChecker({ rules: [{ tool: 'danger', action: 'allow' }] })
    const result = await checker.check(denyTool, {}, ctx)
    expect(result._tag).toBe('deny')
  })
})
