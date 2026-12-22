import { generateId } from '../shared/index.js'
import { errorMessage } from '../shared/utils/string.js'
import { createDAPClient, type DAPClient, type DAPTransport } from './protocol.js'
import type { Breakpoint, DAPConfig, DAPSession, StackFrame, Variable } from './types.js'

type DebugSpawn = (config: DAPConfig) => DAPTransport

const DAP_INIT_TIMEOUT_MS = 120_000

const DAP_DISCONNECT_TIMEOUT_MS = 10_000

type DAPInitializeBody = { supportsConfigurationDoneRequest?: boolean }

async function dapInitialize(client: DAPClient, adapterID: string): Promise<DAPInitializeBody> {
  return (await client.request(
    'initialize',
    {
      clientID: 'c0de-agent',
      adapterID,
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: 'path',
    },
    DAP_INIT_TIMEOUT_MS,
  )) as DAPInitializeBody
}

function dapLaunchArguments(config: DAPConfig): Record<string, unknown> {
  return {
    type: config.adapter,
    program: config.program,
    args: config.args,
    cwd: config.cwd,
    stopOnEntry: false,
    ...config.launchArgs,
  }
}

function dapLaunchRequest(client: DAPClient, config: DAPConfig): Promise<unknown> {
  const cmd = config.request === 'attach' ? 'attach' : 'launch'
  return client.request(cmd, dapLaunchArguments(config), DAP_INIT_TIMEOUT_MS)
}

const DAP_CONFIGURATION_DONE_TIMEOUT_MS = 10_000

async function dapConfigurationDone(client: DAPClient): Promise<void> {
  try {
    await client.request('configurationDone', {}, DAP_CONFIGURATION_DONE_TIMEOUT_MS)
  } catch (e) {
    console.warn('[dap] configurationDone failed:', errorMessage(e))
  }
}

async function dapSetBreakpoints(
  client: DAPClient,
  file: string,
  bps: Breakpoint[],
): Promise<unknown> {
  return client.request('setBreakpoints', {
    source: { path: file },
    breakpoints: bps.map((b) => ({ line: b.line, condition: b.condition })),
  })
}

async function dapContinue(client: DAPClient, threadId: number): Promise<unknown> {
  return client.request('continue', { threadId })
}

async function dapStep(
  client: DAPClient,
  threadId: number,
  kind: 'over' | 'in' | 'out',
): Promise<unknown> {
  const command = kind === 'in' ? 'stepIn' : kind === 'out' ? 'stepOut' : 'next'
  return client.request(command, { threadId })
}

async function dapStackTrace(client: DAPClient, threadId: number): Promise<StackFrame[]> {
  const body = (await client.request('stackTrace', { threadId })) as
    | { stackFrames?: StackFrame[] }
    | undefined
  return body?.stackFrames ?? []
}

async function dapVariables(client: DAPClient, frameId: number): Promise<Variable[]> {
  const scopesBody = (await client.request('scopes', { frameId })) as
    | { scopes?: Array<{ variablesReference?: number }> }
    | undefined
  const refs = scopesBody?.scopes ?? []
  const out: Variable[] = []
  for (const s of refs) {
    if (s.variablesReference === undefined) continue
    const vBody = (await client.request('variables', {
      variablesReference: s.variablesReference,
    })) as { variables?: Variable[] } | undefined
    out.push(...(vBody?.variables ?? []))
  }
  return out
}

async function dapEvaluate(
  client: DAPClient,
  frameId: number,
  expression: string,
): Promise<string> {
  const body = (await client.request('evaluate', { expression, frameId, context: 'repl' })) as
    | { result?: string }
    | undefined
  return body?.result ?? ''
}

type ManagedSession = {
  session: DAPSession
  client: DAPClient
  config: DAPConfig
  breakpoints: Map<string, Breakpoint[]>
}

type DebugSessionManager = {
  start: (
    spawn: DebugSpawn,
    config: DAPConfig,
  ) => Promise<{ sessionId: string; threadId: number | null }>
  setBreakpoint: (sessionId: string, bp: Breakpoint) => Promise<unknown>
  continue: (sessionId: string, threadId: number) => Promise<unknown>
  step: (sessionId: string, threadId: number, kind: 'over' | 'in' | 'out') => Promise<unknown>
  stack: (sessionId: string, threadId: number) => Promise<StackFrame[]>
  variables: (sessionId: string, frameId: number) => Promise<Variable[]>
  evaluate: (sessionId: string, frameId: number, expression: string) => Promise<string>
  stop: (sessionId: string) => Promise<void>
  getSession: (sessionId: string) => DAPSession | undefined
}

function createDebugSessionManager(): DebugSessionManager {
  const sessions = new Map<string, ManagedSession>()

  const require = (sessionId: string): ManagedSession => {
    const s = sessions.get(sessionId)
    if (!s) throw new Error(`DAP session "${sessionId}" not found`)
    return s
  }

  return {
    async start(spawn, config) {
      const transport = spawn(config)
      const client = createDAPClient(transport)
      const session: DAPSession = {
        id: generateId(),
        adapter: config.adapter,
        program: config.program,
        state: 'running',
      }
      let lastThread: number | null = null
      client.on('stopped', (body) => {
        session.state = 'paused'
        const tid = (body as { threadId?: number } | undefined)?.threadId
        if (typeof tid === 'number') lastThread = tid
      })
      client.on('terminated', () => {
        session.state = 'stopped'
      })

      try {
        const initBody = await dapInitialize(client, config.adapter)
        const launchPromise = dapLaunchRequest(client, config)
        if (initBody?.supportsConfigurationDoneRequest === true) {
          await dapConfigurationDone(client)
        }
        await launchPromise
      } catch (e) {
        client.dispose()
        throw e
      }
      sessions.set(session.id, { session, client, config, breakpoints: new Map() })
      return { sessionId: session.id, threadId: lastThread }
    },
    setBreakpoint(sessionId, bp) {
      const managed = require(sessionId)
      const existing = managed.breakpoints.get(bp.file) ?? []
      const next = [...existing.filter((b) => b.line !== bp.line), bp]
      managed.breakpoints.set(bp.file, next)
      return dapSetBreakpoints(managed.client, bp.file, next)
    },
    continue(sessionId, threadId) {
      return dapContinue(require(sessionId).client, threadId)
    },
    step(sessionId, threadId, kind) {
      return dapStep(require(sessionId).client, threadId, kind)
    },
    stack(sessionId, threadId) {
      return dapStackTrace(require(sessionId).client, threadId)
    },
    variables(sessionId, frameId) {
      return dapVariables(require(sessionId).client, frameId)
    },
    evaluate(sessionId, frameId, expression) {
      return dapEvaluate(require(sessionId).client, frameId, expression)
    },
    async stop(sessionId) {
      const s = sessions.get(sessionId)
      if (!s) return
      s.session.state = 'stopped'
      try {
        await s.client.request('disconnect', {}, DAP_DISCONNECT_TIMEOUT_MS)
      } catch (e) {
        console.warn('[dap] disconnect failed:', errorMessage(e))
      }
      s.client.dispose()
      sessions.delete(sessionId)
    },
    getSession(sessionId) {
      return sessions.get(sessionId)?.session
    },
  }
}

export type { DebugSessionManager, DebugSpawn }
export { createDebugSessionManager, dapVariables }
