import { describe, expect, it } from 'vitest'
import { createFramer, type DAPTransport, encodeMessage } from './protocol.js'
import { createDebugSessionManager } from './session.js'
import type { DAPConfig } from './types.js'

type RecordedRequest = { command: string; args?: unknown }

type HarnessOptions = {
  initBody?: Record<string, unknown>
  launchWaitsForConfigurationDone?: boolean
}

function recordingTransport(log: RecordedRequest[], opts: HarnessOptions = {}): DAPTransport {
  const dataHandlers: Array<(chunk: string | Uint8Array) => void> = []
  const framer = createFramer()
  const heldLaunch: Array<{ seq: number }> = []
  const reply = (seq: number, body: unknown): void => {
    const resp = encodeMessage(
      JSON.stringify({
        seq: 10_000 + seq,
        type: 'response',
        request_seq: seq,
        success: true,
        body,
      }),
    )
    for (const h of dataHandlers) h(resp)
  }
  framer.onMessage((json) => {
    const msg = JSON.parse(json) as {
      type: string
      seq: number
      command: string
      arguments?: unknown
    }
    if (msg.type !== 'request') return
    log.push({ command: msg.command, args: msg.arguments })
    const body =
      msg.command === 'setBreakpoints'
        ? { breakpoints: [{ verified: true }] }
        : msg.command === 'stackTrace'
          ? { stackFrames: [] }
          : msg.command === 'initialize'
            ? (opts.initBody ?? {})
            : {}
    if (
      opts.launchWaitsForConfigurationDone &&
      (msg.command === 'launch' || msg.command === 'attach')
    ) {
      heldLaunch.push({ seq: msg.seq })
      return
    }
    if (msg.command === 'configurationDone' && heldLaunch.length > 0) {
      reply(msg.seq, body)
      for (const held of heldLaunch.splice(0)) reply(held.seq, {})
      return
    }
    reply(msg.seq, body)
  })
  return {
    write: (chunk) => framer.feed(chunk),
    onData: (h) => dataHandlers.push(h),
    onClose: () => {},
    close: () => {},
  }
}

const CONFIG: DAPConfig = { adapter: 'test', program: 'app.js' }

async function startSession(log: RecordedRequest[]) {
  const manager = createDebugSessionManager()
  const { sessionId } = await manager.start(() => recordingTransport(log), CONFIG)
  return { manager, sessionId }
}

function breakpointLines(log: RecordedRequest[], index = -1): number[] {
  const calls = log.filter((r) => r.command === 'setBreakpoints')
  const call = calls.at(index)
  const bps =
    (call?.args as { breakpoints?: Array<{ line: number }> } | undefined)?.breakpoints ?? []
  return bps.map((b) => b.line)
}

describe('createDebugSessionManager — 断点累积', () => {
  it('第二次设置同文件断点时必须携带已有断点（DAP 为替换语义）', async () => {
    const log: RecordedRequest[] = []
    const { manager, sessionId } = await startSession(log)

    await manager.setBreakpoint(sessionId, { file: 'a.js', line: 5 })
    await manager.setBreakpoint(sessionId, { file: 'a.js', line: 9 })

    expect(breakpointLines(log, 0)).toEqual([5])
    expect(breakpointLines(log, 1)).toEqual([5, 9])
  })

  it('不同文件的断点互不影响', async () => {
    const log: RecordedRequest[] = []
    const { manager, sessionId } = await startSession(log)

    await manager.setBreakpoint(sessionId, { file: 'a.js', line: 5 })
    await manager.setBreakpoint(sessionId, { file: 'b.js', line: 7 })
    await manager.setBreakpoint(sessionId, { file: 'a.js', line: 12 })

    const last = log.filter((r) => r.command === 'setBreakpoints').at(-1)
    const lastArgs = last?.args as { source?: { path?: string } } | undefined
    expect(lastArgs?.source?.path).toBe('a.js')
    expect(breakpointLines(log)).toEqual([5, 12])
  })

  it('同一行重复设置（如更新条件）不产生重复条目', async () => {
    const log: RecordedRequest[] = []
    const { manager, sessionId } = await startSession(log)

    await manager.setBreakpoint(sessionId, { file: 'a.js', line: 5 })
    await manager.setBreakpoint(sessionId, { file: 'a.js', line: 5, condition: 'x > 1' })

    const calls = log.filter((r) => r.command === 'setBreakpoints')
    expect(breakpointLines(log)).toEqual([5])
    const lastArgs = calls.at(-1)?.args as
      | { breakpoints?: Array<{ line: number; condition?: string }> }
      | undefined
    expect(lastArgs?.breakpoints).toEqual([{ line: 5, condition: 'x > 1' }])
  })

  it('会话停止后断点记录一并清理（同 id 复用不串味）', async () => {
    const log: RecordedRequest[] = []
    const { manager, sessionId } = await startSession(log)

    await manager.setBreakpoint(sessionId, { file: 'a.js', line: 5 })
    await manager.stop(sessionId)
    const second = await manager.start(() => recordingTransport(log), CONFIG)
    await manager.setBreakpoint(second.sessionId, { file: 'a.js', line: 9 })
    expect(breakpointLines(log)).toEqual([9])
  })
})

describe('createDebugSessionManager — 启动握手', () => {
  it('launch 参数带 type（适配器 id），launchArgs 可覆盖', async () => {
    const log: RecordedRequest[] = []
    const manager = createDebugSessionManager()
    await manager.start(() => recordingTransport(log), {
      adapter: 'node',
      program: '/tmp/app.mjs',
      cwd: '/tmp',
      launchArgs: { stopOnEntry: true },
    })
    const launch = log.find((r) => r.command === 'launch')
    expect(launch?.args).toMatchObject({
      type: 'node',
      program: '/tmp/app.mjs',
      cwd: '/tmp',
      stopOnEntry: true,
    })
  })

  it('适配器声明 supportsConfigurationDoneRequest 时补发 configurationDone', async () => {
    const log: RecordedRequest[] = []
    const manager = createDebugSessionManager()
    await manager.start(
      () => recordingTransport(log, { initBody: { supportsConfigurationDoneRequest: true } }),
      CONFIG,
    )
    const commands = log.map((r) => r.command)
    expect(commands).toContain('configurationDone')
    expect(commands.indexOf('launch')).toBeLessThan(commands.indexOf('configurationDone'))
  })

  it('未声明该能力的适配器不发 configurationDone', async () => {
    const log: RecordedRequest[] = []
    const { manager, sessionId } = await startSession(log)
    expect(log.map((r) => r.command)).not.toContain('configurationDone')
    expect(manager.getSession(sessionId)?.state).toBe('running')
  })

  it('launch 响应依赖 configurationDone 时 start() 仍能完成', { timeout: 5000 }, async () => {
    const log: RecordedRequest[] = []
    const manager = createDebugSessionManager()
    const { sessionId } = await manager.start(
      () =>
        recordingTransport(log, {
          initBody: { supportsConfigurationDoneRequest: true },
          launchWaitsForConfigurationDone: true,
        }),
      CONFIG,
    )
    expect(sessionId).toBeTruthy()
    expect(log.map((r) => r.command)).toEqual(['initialize', 'launch', 'configurationDone'])
  })
})
