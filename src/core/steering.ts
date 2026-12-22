import type { AgentState } from '../shared/types/agent.js'

function injectSteering(state: AgentState, message: string): void {
  state.steeringQueue.push(message)
}

function drainSteering(state: AgentState): string[] {
  const messages = [...state.steeringQueue]
  state.steeringQueue.length = 0
  return messages
}

function clearSteering(state: AgentState): void {
  state.steeringQueue.length = 0
}

export { clearSteering, drainSteering, injectSteering }
