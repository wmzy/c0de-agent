import { abortAgent, injectSteering, pauseAgent, resumeAgent } from '../core/index.js'
import type { AgentDependencies } from '../core/types.js'
import { sleep } from '../shared/timer.js'
import type { AgentState } from '../shared/types/agent.js'
import type { MessageContent } from '../shared/types/message.js'

type FollowUpEntry =
  | { kind?: 'message'; content: MessageContent[]; provider?: string; model?: string }
  | { kind: 'compact' }

type ActiveRun = {
  sessionId: string
  state: AgentState
  deps: AgentDependencies
  parentSessionId?: string
  agentType?: string
  jobId?: string
}

type RunSlot = { kind: 'starting' } | { kind: 'run'; run: ActiveRun }

type AgentManager = {
  tryAcquire(sessionId: string): boolean
  register(run: ActiveRun): void
  get(sessionId: string): ActiveRun | undefined
  isStarting(sessionId: string): boolean
  unregister(sessionId: string): void
  size(): number
  abort(sessionId: string): boolean
  pause(sessionId: string, reason?: string): boolean
  resume(sessionId: string): boolean
  abortCascade(sessionId: string): boolean
  pauseCascade(sessionId: string, reason?: string): boolean
  resumeCascade(sessionId: string): boolean
  pauseAll(
    timeoutMs?: number,
  ): Promise<{ paused: number; forcedAbort: number; pausedIds: string[] }>
  steer(sessionId: string, message: string): boolean
  enqueueFollowUp(sessionId: string, entry: FollowUpEntry): number
  prependFollowUp(sessionId: string, entry: FollowUpEntry): void
  takeFollowUp(sessionId: string): FollowUpEntry | undefined
  followUpCount(sessionId: string): number
  clearFollowUps(sessionId: string): void
  backgroundJobs(): ActiveRun[]
  listActive(): Array<{
    sessionId: string
    agentType?: string
    parentSessionId?: string
    jobId?: string
    model?: string
    startedAt?: number
    status: 'running' | 'paused' | 'idle' | 'stopped' | 'interrupted'
    currentTool?: string
  }>
  dispose(): void
}

function slotRun(slot: RunSlot | undefined): ActiveRun | undefined {
  return slot?.kind === 'run' ? slot.run : undefined
}

function cascadeTargets(runs: Map<string, RunSlot>, sessionId: string): ActiveRun[] {
  const main = slotRun(runs.get(sessionId))
  const children = Array.from(runs.values())
    .map((slot) => slotRun(slot))
    .filter((r): r is ActiveRun => r?.parentSessionId === sessionId)
  return main ? [main, ...children] : children
}

function createAgentManager(): AgentManager {
  const runs = new Map<string, RunSlot>()
  const followUps = new Map<string, FollowUpEntry[]>()

  const manager: AgentManager = {
    tryAcquire(sessionId) {
      if (runs.has(sessionId)) return false
      runs.set(sessionId, { kind: 'starting' })
      return true
    },
    register(run) {
      runs.set(run.sessionId, { kind: 'run', run })
    },
    get(sessionId) {
      return slotRun(runs.get(sessionId))
    },
    isStarting(sessionId) {
      return runs.get(sessionId)?.kind === 'starting'
    },
    unregister(sessionId) {
      runs.delete(sessionId)
    },
    size() {
      let n = 0
      for (const slot of runs.values()) {
        if (slot.kind === 'run') n += 1
      }
      return n
    },
    abort(sessionId) {
      const run = slotRun(runs.get(sessionId))
      if (!run) return false
      abortAgent(run.state)
      return true
    },
    pause(sessionId, reason) {
      const run = slotRun(runs.get(sessionId))
      if (!run) return false
      pauseAgent(run.state, reason)
      return true
    },
    resume(sessionId) {
      const run = slotRun(runs.get(sessionId))
      if (!run) return false
      resumeAgent(run.state)
      return true
    },
    abortCascade(sessionId) {
      const targets = cascadeTargets(runs, sessionId)
      let mainFound = false
      for (const t of targets) {
        if (manager.abort(t.sessionId) && t.sessionId === sessionId) mainFound = true
      }
      return mainFound
    },
    pauseCascade(sessionId, reason) {
      const targets = cascadeTargets(runs, sessionId)
      let mainFound = false
      for (const t of targets) {
        if (manager.pause(t.sessionId, reason) && t.sessionId === sessionId) mainFound = true
      }
      return mainFound
    },
    resumeCascade(sessionId) {
      const targets = cascadeTargets(runs, sessionId)
      let mainFound = false
      for (const t of targets) {
        if (manager.resume(t.sessionId) && t.sessionId === sessionId) mainFound = true
      }
      return mainFound
    },
    async pauseAll(timeoutMs = 30_000): Promise<{
      paused: number
      forcedAbort: number
      pausedIds: string[]
    }> {
      const active = Array.from(runs.values())
        .map((slot) => slotRun(slot))
        .filter((r): r is ActiveRun => r !== undefined && r.state.status._tag === 'running')
      for (const run of active) {
        manager.pause(run.sessionId)
      }
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const stillRunning = active.filter((r) => r.state.status._tag === 'running')
        if (stillRunning.length === 0) break
        await sleep(100)
      }
      let forcedAbort = 0
      for (const run of active) {
        if (run.state.status._tag === 'running') {
          manager.abort(run.sessionId)
          forcedAbort += 1
        }
      }
      const pausedIds = active
        .filter((r) => r.state.status._tag === 'paused')
        .map((r) => r.sessionId)
      return { paused: active.length - forcedAbort, forcedAbort, pausedIds }
    },
    steer(sessionId, message) {
      const run = slotRun(runs.get(sessionId))
      if (!run) return false
      injectSteering(run.state, message)
      return true
    },
    enqueueFollowUp(sessionId, entry) {
      const queue = followUps.get(sessionId) ?? []
      queue.push(entry)
      followUps.set(sessionId, queue)
      return queue.length
    },
    prependFollowUp(sessionId, entry) {
      const queue = followUps.get(sessionId) ?? []
      queue.unshift(entry)
      followUps.set(sessionId, queue)
    },
    takeFollowUp(sessionId) {
      const queue = followUps.get(sessionId)
      if (!queue || queue.length === 0) return undefined
      const next = queue.shift()
      if (queue.length === 0) followUps.delete(sessionId)
      return next
    },
    followUpCount(sessionId) {
      return followUps.get(sessionId)?.length ?? 0
    },
    clearFollowUps(sessionId) {
      followUps.delete(sessionId)
    },
    backgroundJobs() {
      return Array.from(runs.values())
        .map((slot) => slotRun(slot))
        .filter((r): r is ActiveRun => r?.jobId !== undefined)
    },
    listActive() {
      return Array.from(runs.values())
        .map((slot) => slotRun(slot))
        .filter((r): r is ActiveRun => r !== undefined)
        .map((r) => ({
          sessionId: r.sessionId,
          agentType: r.agentType,
          parentSessionId: r.parentSessionId,
          ...(r.jobId ? { jobId: r.jobId } : {}),
          model: r.state.config.model,
          ...(r.state.lastRunStartedAt !== undefined
            ? { startedAt: r.state.lastRunStartedAt }
            : {}),
          status: r.state.status._tag,
          currentTool: r.state.status._tag === 'running' ? r.state.status.currentTool : undefined,
        }))
    },
    dispose() {
      for (const slot of runs.values()) {
        const run = slotRun(slot)
        if (run) manager.abort(run.sessionId)
      }
      runs.clear()
      followUps.clear()
    },
  }

  return manager
}

export type { ActiveRun, AgentManager, FollowUpEntry }
export { createAgentManager }
