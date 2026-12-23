import { Worker } from 'node:worker_threads'
import { errorMessage } from '../../shared/utils/string.js'

const DEFAULT_EVAL_TIMEOUT_MS = 30_000
const MAX_EVAL_OUTPUT_CHARS = 64_000

type EvalToolReply = { ok: true; output: string } | { ok: false; error: string }
type EvalToolHandler = (name: string, input: unknown, signal: AbortSignal) => Promise<EvalToolReply>

type EvalRunOptions = {
  cwd: string
  callTool: EvalToolHandler
  timeoutMs?: number
  maxOutputChars?: number
  signal?: AbortSignal
}

type EvalKernelResult =
  | { ok: true; output: string; logs: string[] }
  | { ok: false; error: string; logs: string[]; timedOut?: boolean; aborted?: boolean }

const EVAL_WORKER_SOURCE = String.raw`
'use strict'
const vm = require('node:vm')
const util = require('node:util')
const { parentPort, workerData } = require('node:worker_threads')

let cwd = (workerData && workerData.cwd) || process.cwd()
let currentRun = null
const pendingTools = new Map()
let toolSeq = 0

function serializeError(err) {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack }
  }
  return { name: 'Error', message: String(err) }
}

function safeFormat(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'undefined') return 'undefined'
  try {
    const json = JSON.stringify(value, function (_key, v) {
      return typeof v === 'bigint' ? String(v) : v
    }, 2)
    if (json !== undefined) return json
  } catch {}
  try {
    return util.inspect(value, { depth: 4, breakLength: 100 })
  } catch {
    return String(value)
  }
}

function emitLog(args) {
  const run = currentRun
  if (!run) return
  const text = util.format.apply(util, args)
  if (run.logChars >= run.maxOutputChars) {
    if (!run.truncatedNotified) {
      run.truncatedNotified = true
      parentPort.postMessage({ type: 'log', runId: run.runId, text: '[output truncated]' })
    }
    return
  }
  const remaining = run.maxOutputChars - run.logChars
  const clipped = text.length > remaining ? text.slice(0, remaining) : text
  run.logChars += clipped.length
  if (clipped.length < text.length) run.truncatedNotified = true
  parentPort.postMessage({
    type: 'log',
    runId: run.runId,
    text: clipped + (clipped.length < text.length ? '\n[output truncated]' : ''),
  })
}

const guestConsole = {}
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  guestConsole[level] = function () {
    emitLog(Array.prototype.slice.call(arguments))
  }
}

function requestTool(name, input) {
  if (!currentRun) {
    return Promise.reject(new Error('tool calls are only allowed while eval code is running'))
  }
  const runId = currentRun.runId
  const callId = String(++toolSeq)
  return new Promise(function (resolve, reject) {
    pendingTools.set(callId, { resolve: resolve, reject: reject })
    parentPort.postMessage({ type: 'tool-call', runId: runId, callId: callId, name: name, input: input })
  })
}

const guestTools = Object.freeze({
  read: function (input) { return requestTool('read', input) },
  grep: function (input) { return requestTool('grep', input) },
  glob: function (input) { return requestTool('glob', input) },
})

const guestProcess = Object.freeze({
  platform: process.platform,
  arch: process.arch,
  version: process.version,
  cwd: function () { return cwd },
  env: Object.freeze({}),
  exit: function () { throw new Error('process.exit is disabled in eval') },
})

const sandbox = {
  console: guestConsole,
  tools: guestTools,
  process: guestProcess,
  URL: URL,
  URLSearchParams: URLSearchParams,
  TextEncoder: TextEncoder,
  TextDecoder: TextDecoder,
  structuredClone: structuredClone,
  atob: atob,
  btoa: btoa,
}
const context = vm.createContext(sandbox, {
  name: 'c0de-eval',
  codeGeneration: { strings: false, wasm: false },
})

function needsAsyncWrapper(err) {
  if (!(err instanceof SyntaxError)) return false
  const message = String(err.message)
  return /await is only valid/i.test(message) || /Illegal return statement/i.test(message)
}

async function runCode(msg) {
  const runId = msg.runId
  if (typeof msg.cwd === 'string' && msg.cwd.length > 0) cwd = msg.cwd
  const maxOutputChars =
    typeof msg.maxOutputChars === 'number' && msg.maxOutputChars > 0
      ? msg.maxOutputChars
      : 64000
  const run = { runId: runId, maxOutputChars: maxOutputChars, logChars: 0, truncatedNotified: false }
  currentRun = run
  try {
    let value
    try {
      const script = new vm.Script(String(msg.code), { filename: 'eval.js' })
      value = script.runInContext(context)
    } catch (err) {
      if (!needsAsyncWrapper(err)) throw err
      const wrapped = new vm.Script(
        '(async () => {\n' + String(msg.code) + '\n})()',
        { filename: 'eval.js' },
      )
      value = wrapped.runInContext(context)
    }
    if (value && typeof value.then === 'function') value = await value
    let valueText = ''
    if (typeof value !== 'undefined') {
      valueText = safeFormat(value)
      const remaining = Math.max(0, maxOutputChars - run.logChars)
      if (valueText.length > remaining) {
        valueText = valueText.slice(0, remaining) + '\n[output truncated]'
      }
    }
    parentPort.postMessage({ type: 'result', runId: runId, ok: true, valueText: valueText })
  } catch (err) {
    parentPort.postMessage({ type: 'result', runId: runId, ok: false, error: serializeError(err) })
  } finally {
    currentRun = null
  }
}

parentPort.on('message', function (msg) {
  if (!msg || typeof msg !== 'object') return
  if (msg.type === 'eval') {
    void runCode(msg)
    return
  }
  if (msg.type === 'tool-result') {
    const entry = pendingTools.get(msg.callId)
    if (!entry) return
    pendingTools.delete(msg.callId)
    if (msg.ok) entry.resolve(msg.output)
    else entry.reject(new Error(typeof msg.error === 'string' ? msg.error : 'tool failed'))
  }
})
`

type PendingRun = {
  runId: number
  logs: string[]
  logChars: number
  truncated: boolean
  maxOutputChars: number
  callTool: EvalToolHandler
  toolController: AbortController
  timer?: ReturnType<typeof setTimeout>
  removeAbort?: () => void
  finished: boolean
  resolve: (result: EvalKernelResult) => void
}

type EvalSession = {
  id: string
  worker: Worker
  active?: PendingRun
  queue: Promise<void>
  runSeq: number
  dead: boolean
}

const sessions = new Map<string, EvalSession>()

function formatWorkerError(error: unknown): string {
  if (typeof error === 'string') return error
  if (error !== null && typeof error === 'object') {
    const e = error as { name?: unknown; message?: unknown }
    const name = typeof e.name === 'string' ? e.name : 'Error'
    const message = typeof e.message === 'string' ? e.message : String(error)
    return name !== 'Error' && name.length > 0 ? `${name}: ${message}` : message
  }
  return String(error)
}

function appendLog(active: PendingRun, text: string): void {
  if (active.logChars >= active.maxOutputChars) {
    if (!active.truncated) {
      active.truncated = true
      active.logs.push('[output truncated]')
    }
    return
  }
  const remaining = active.maxOutputChars - active.logChars
  const clipped = text.length > remaining ? text.slice(0, remaining) : text
  active.logChars += clipped.length
  if (clipped.length > 0) active.logs.push(clipped)
  if (clipped.length < text.length) {
    active.truncated = true
    active.logs.push('[output truncated]')
  }
}

function composeOutput(active: PendingRun, valueText: string): string {
  const parts: string[] = []
  if (active.logs.length > 0) parts.push(active.logs.join('\n'))
  if (valueText.length > 0) parts.push(valueText)
  let output = parts.join('\n')
  if (output.length > active.maxOutputChars) {
    output = `${output.slice(0, active.maxOutputChars)}\n[output truncated]`
  }
  return output
}

function dropSession(session: EvalSession): void {
  session.dead = true
  if (sessions.get(session.id) === session) sessions.delete(session.id)
}

function finishRun(
  session: EvalSession,
  active: PendingRun,
  result: EvalKernelResult,
  terminate: boolean,
): void {
  if (active.finished) return
  active.finished = true
  if (active.timer !== undefined) clearTimeout(active.timer)
  active.removeAbort?.()
  active.toolController.abort()
  if (session.active === active) session.active = undefined
  if (terminate) {
    dropSession(session)
    void session.worker.terminate().catch(() => {})
  } else if (!session.dead) {
    session.worker.unref()
  }
  active.resolve(result)
}

function failWorker(session: EvalSession, message: string): void {
  dropSession(session)
  const active = session.active
  if (active) {
    finishRun(session, active, { ok: false, error: message, logs: [...active.logs] }, false)
  }
}

function handleToolCall(
  session: EvalSession,
  active: PendingRun,
  callId: string,
  name: string,
  input: unknown,
): void {
  const respond = (payload: EvalToolReply): void => {
    if (active.finished || session.dead) return
    session.worker.postMessage(
      payload.ok
        ? { type: 'tool-result', callId, ok: true, output: payload.output }
        : { type: 'tool-result', callId, ok: false, error: payload.error },
    )
  }
  Promise.resolve()
    .then(() => active.callTool(name, input, active.toolController.signal))
    .then(respond)
    .catch((err: unknown) => respond({ ok: false, error: errorMessage(err) }))
}

function handleWorkerMessage(session: EvalSession, raw: unknown): void {
  if (raw === null || typeof raw !== 'object') return
  const msg = raw as Record<string, unknown>
  const active = session.active
  if (!active) return
  if (typeof msg.runId === 'number' && msg.runId !== active.runId) return
  const type = msg.type
  if (type === 'log' && typeof msg.text === 'string') {
    appendLog(active, msg.text)
    return
  }
  if (type === 'tool-call' && typeof msg.callId === 'string' && typeof msg.name === 'string') {
    handleToolCall(session, active, msg.callId, msg.name, msg.input)
    return
  }
  if (type === 'result') {
    if (msg.ok === true) {
      const valueText = typeof msg.valueText === 'string' ? msg.valueText : ''
      finishRun(
        session,
        active,
        { ok: true, output: composeOutput(active, valueText), logs: [...active.logs] },
        false,
      )
    } else {
      finishRun(
        session,
        active,
        { ok: false, error: formatWorkerError(msg.error), logs: [...active.logs] },
        false,
      )
    }
  }
}

function attachWorker(session: EvalSession): void {
  session.worker.on('message', (msg: unknown) => handleWorkerMessage(session, msg))
  session.worker.on('messageerror', (err: unknown) => {
    failWorker(session, `eval worker message error: ${errorMessage(err)}`)
  })
  session.worker.on('error', (err: unknown) => {
    failWorker(session, `eval worker error: ${errorMessage(err)}`)
  })
  session.worker.on('exit', (code: number) => {
    if (session.dead) return
    failWorker(session, `eval worker exited unexpectedly (code ${code})`)
  })
}

function createSession(id: string, cwd: string): EvalSession {
  const worker = new Worker(EVAL_WORKER_SOURCE, {
    eval: true,
    workerData: { cwd },
  })
  worker.unref()
  const session: EvalSession = {
    id,
    worker,
    queue: Promise.resolve(),
    runSeq: 0,
    dead: false,
  }
  attachWorker(session)
  return session
}

function getOrCreateSession(id: string, cwd: string): EvalSession {
  let session = sessions.get(id)
  if (session === undefined || session.dead) {
    session = createSession(id, cwd)
    sessions.set(id, session)
  }
  return session
}

function executeRun(
  session: EvalSession,
  code: string,
  options: EvalRunOptions,
): Promise<EvalKernelResult> {
  return new Promise<EvalKernelResult>((resolve) => {
    if (session.dead) {
      resolve({ ok: false, error: 'eval session was reset', logs: [] })
      return
    }
    if (options.signal?.aborted) {
      resolve({ ok: false, error: 'eval aborted', logs: [], aborted: true })
      return
    }
    const runId = ++session.runSeq
    const timeoutMs =
      options.timeoutMs !== undefined && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_EVAL_TIMEOUT_MS
    const maxOutputChars =
      options.maxOutputChars !== undefined && options.maxOutputChars > 0
        ? options.maxOutputChars
        : MAX_EVAL_OUTPUT_CHARS
    const controller = new AbortController()
    const active: PendingRun = {
      runId,
      logs: [],
      logChars: 0,
      truncated: false,
      maxOutputChars,
      callTool: options.callTool,
      toolController: controller,
      finished: false,
      resolve,
    }
    session.active = active
    session.worker.ref()
    active.timer = setTimeout(() => {
      finishRun(
        session,
        active,
        {
          ok: false,
          error: `eval timed out after ${timeoutMs}ms`,
          logs: [...active.logs],
          timedOut: true,
        },
        true,
      )
    }, timeoutMs)
    if (options.signal) {
      const signal = options.signal
      const onAbort = (): void => {
        finishRun(
          session,
          active,
          { ok: false, error: 'eval aborted', logs: [...active.logs], aborted: true },
          true,
        )
      }
      signal.addEventListener('abort', onAbort, { once: true })
      active.removeAbort = () => signal.removeEventListener('abort', onAbort)
    }
    try {
      session.worker.postMessage({
        type: 'eval',
        runId,
        code,
        cwd: options.cwd,
        maxOutputChars,
      })
    } catch (err) {
      finishRun(
        session,
        active,
        { ok: false, error: `eval worker failed: ${errorMessage(err)}`, logs: [] },
        true,
      )
    }
  })
}

function runEvalCell(
  sessionId: string,
  code: string,
  options: EvalRunOptions,
): Promise<EvalKernelResult> {
  const session = getOrCreateSession(sessionId, options.cwd)
  const task = session.queue.then(() => executeRun(session, code, options))
  session.queue = task.then(
    () => undefined,
    () => undefined,
  )
  return task
}

async function resetEvalSession(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId)
  if (session === undefined) return
  const active = session.active
  if (active) {
    finishRun(
      session,
      active,
      { ok: false, error: 'eval session reset', logs: [...active.logs] },
      true,
    )
    return
  }
  dropSession(session)
  await session.worker.terminate().catch(() => {})
}

async function disposeAllEvalSessions(): Promise<void> {
  const ids = [...sessions.keys()]
  await Promise.all(ids.map((id) => resetEvalSession(id)))
}

function hasEvalSession(sessionId: string): boolean {
  const session = sessions.get(sessionId)
  return session !== undefined && !session.dead
}

export type { EvalKernelResult, EvalRunOptions, EvalToolHandler, EvalToolReply }
export {
  DEFAULT_EVAL_TIMEOUT_MS,
  disposeAllEvalSessions,
  hasEvalSession,
  MAX_EVAL_OUTPUT_CHARS,
  resetEvalSession,
  runEvalCell,
}
