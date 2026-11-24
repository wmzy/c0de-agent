// src/server/permission/interactive.test.ts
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

/** helper：每个 checker 配独立 store */
function makeChecker(
  opts: {
    alwaysAllow?: string[]
    alwaysDeny?: string[]
    rules?: PermissionRule[]
    getMode?: () => 'default' | 'auto'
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

    // 回调被调用
    await Promise.resolve()
    expect(calledWith).not.toBeNull()
    const req = calledWith as unknown as { toolCallId: string; tool: string; input: unknown }
    expect(req.tool).toBe('write')
    expect(req.input).toEqual({ path: 'test.txt' })
    expect(checker.hasPending(req.toolCallId)).toBe(true)
    expect(checker.pendingCount()).toBe(1)

    // 确认后解除阻塞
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
    // 验证架构核心：pending 在全局 store，不挂在 checker/run 上。
    // 即使创建 checker 的 run 被注销（checker 实例丢弃），store 仍能 resolve。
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

    // 模拟 agent run 被注销：checker 实例不再被引用。
    // 但 store 仍持有 pending，confirm 仍能 resolve。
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
    // auto 模式应同步放行；若误走阻塞路径，超时竞态会让用例明确失败而非挂起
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

  // ── P1#3: pending 超时与 abort 联动 ──────────────────────────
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
      // 让 onPermissionRequired 回调 + register 执行
      await Promise.resolve()
      expect(captured).not.toBeNull()
      const id = captured as unknown as string
      expect(checker.hasPending(id)).toBe(true)

      // 不 confirm，推进时间到超时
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

      // 超时：仅触发通知，pending 仍在
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
      expect(timedOut).toHaveLength(1)
      expect(checker.hasPending(id)).toBe(true)
      expect(checker.pendingCount()).toBe(1)

      // 用户重开弹窗后确认：工具执行一次，无重复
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

      // 首层超时：仅提示，pending 仍在
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
      expect(timedOut).toHaveLength(1)
      expect(expired).toHaveLength(0)
      expect(checker.hasPending(id)).toBe(true)

      // 宽限期（默认 25 分钟）过后：兜底拒绝 + onExpired + 清理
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

      vi.advanceTimersByTime(1000) // 首层超时提示
      await Promise.resolve()
      expect(checker.hasPending(id)).toBe(true)

      expect(checker.confirm(id, true)).toBe(true)
      const result = await checkPromise
      expect(result._tag).toBe('allow')

      // 推进超过宽限期：onExpired 不应再触发（timer 已被 settle 清理）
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

      // 推进远超超时；confirm 已 clear 定时器，不应有任何副作用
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
  // 回归：ask 权限每次都在 run 级 AbortSignal 上 addEventListener('abort')，
  // 但确认/超时终结后从不 removeEventListener——同一次 run 里第 11 次权限确认
  // 起 Node 打 MaxListenersExceededWarning，且每个监听器闭包（toolCallId + store）
  // 随 signal 活到 run 结束（signal 属于整个 run，长会话累积）。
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
    // 监听器在 onPermissionRequired 之后注册：等待它真正挂上再 abort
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

      store.resolve('t1', true) // confirm → 应 clear 定时器
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(resolve).toHaveBeenCalledWith({ _tag: 'allow' })

      // 推进远超超时；若未 clear，定时器会再调一次 resolve
      vi.advanceTimersByTime(5000)
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(store.has('t1')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('默认超时为 5 分钟（DEFAULT_PERMISSION_TIMEOUT_MS）', () => {
    // 导出常量便于配置/测试引用，值固定 300_000ms
    expect(DEFAULT_PERMISSION_TIMEOUT_MS).toBe(5 * 60 * 1000)
  })

  // 回归：timeoutMs/expireGraceMs 来自 config（server.ts 直传），调用点只校验
  // 「> 0」、无上界钳制——用户设「30 天」（2_592_000_000ms > 2^31-1）时 Node 把
  // setTimeout 钳到 1ms：权限请求注册即被「超时自动拒绝」，用户根本没机会确认。
  // 与 bash timeout / 更新检查间隔同型（超 32 位上限的 timer 时长必须钳制）。
  it('clamps a huge timeoutMs to the 32-bit ceiling instead of denying instantly', () => {
    vi.useFakeTimers()
    try {
      const store = createPermissionStore({ timeoutMs: 30 * 24 * 60 * 60 * 1000 })
      const resolve = vi.fn()
      store.register('big-t', {
        request: { toolCallId: 'big-t', tool: 'x', input: {} },
        resolve,
      })
      // 修复前：timer 被钳到 1ms，推进 10s 时早已 deny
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
      vi.advanceTimersByTime(1000) // 首层超时：仅提示
      expect(onTimeout).toHaveBeenCalledTimes(1)
      expect(resolve).not.toHaveBeenCalled()
      // 修复前：宽限 timer 被钳到 1ms，首层提示后立刻自动拒绝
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

    // 两个 resolver 都被 settle 为 deny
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
    // store 清空
    expect(store.size()).toBe(0)
    expect(store.has('p1')).toBe(false)

    // 微任务 flush 后确认 resolver 不会再被调用（定时器已 clear）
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
