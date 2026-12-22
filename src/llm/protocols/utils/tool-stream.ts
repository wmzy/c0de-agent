import { llmError, parseErrorMarker } from '../../schema/errors.js'
import type {
  StreamEvent,
  ToolCallEvent,
  ToolInputDelta,
  ToolInputEnd,
  ToolInputStart,
} from '../../schema/events.js'
import type { ToolCallID } from '../../schema/ids.js'

type PendingTool = {
  id: ToolCallID
  name: string
  input: string
  started: boolean
}

type ToolStreamState = Record<number, PendingTool>

type DeltaInput = {
  index: number
  id?: string
  name?: string
  argumentsDelta?: string
}

type AppendOutcome = {
  state: ToolStreamState
  events: StreamEvent[]
}

const empty = (): ToolStreamState => ({})

const appendOrStart = (state: ToolStreamState, delta: DeltaInput): AppendOutcome => {
  const current = state[delta.index]
  const events: StreamEvent[] = []
  let next: PendingTool
  if (current === undefined) {
    next = { id: delta.id ?? '', name: delta.name ?? '', input: '', started: false }
  } else {
    next = { ...current }
  }
  if (next.id === '' && delta.id) next.id = delta.id
  if (next.name === '' && delta.name) next.name = delta.name
  const identityReady = next.id !== '' && next.name !== ''
  if (identityReady && !next.started) {
    const start: ToolInputStart = { type: 'tool-input-start', id: next.id, name: next.name }
    events.push(start)
    next.started = true
    if (next.input.length > 0) {
      const buffered: ToolInputDelta = {
        type: 'tool-input-delta',
        id: next.id,
        name: next.name,
        text: next.input,
      }
      events.push(buffered)
    }
  }
  if (delta.argumentsDelta !== undefined && delta.argumentsDelta.length > 0) {
    next.input += delta.argumentsDelta
    if (next.started) {
      const d: ToolInputDelta = {
        type: 'tool-input-delta',
        id: next.id,
        name: next.name,
        text: delta.argumentsDelta,
      }
      events.push(d)
    }
  }
  return { state: { ...state, [delta.index]: next }, events }
}

type FinishedTool = { id: ToolCallID; name: string; input: unknown }

type FinishAllOutcome = {
  state: ToolStreamState
  events: StreamEvent[]
  tools: FinishedTool[]
}

const parseToolInput = (raw: string): unknown => {
  const source = raw.length === 0 ? '{}' : raw
  try {
    return JSON.parse(source)
  } catch {
    throw llmError('ProviderShared', 'stream', {
      _tag: 'InvalidProviderOutput',
      message: `Invalid JSON tool arguments: ${source}`,
      raw: source,
    })
  }
}

const finishAll = (state: ToolStreamState): FinishAllOutcome => {
  const events: StreamEvent[] = []
  const tools: FinishedTool[] = []
  for (const key of Object.keys(state)) {
    const tool = state[Number(key)]
    if (tool === undefined) continue
    if (!tool.started) continue
    const end: ToolInputEnd = { type: 'tool-input-end', id: tool.id, name: tool.name }
    events.push(end)
    let input: unknown
    try {
      input = parseToolInput(tool.input)
    } catch (e) {
      input = parseErrorMarker(e, tool.input)
    }
    tools.push({ id: tool.id, name: tool.name, input })
    const call: ToolCallEvent = { type: 'tool-call', id: tool.id, name: tool.name, input }
    events.push(call)
  }
  return { state: {}, events, tools }
}

export type { AppendOutcome, DeltaInput, FinishAllOutcome, FinishedTool, ToolStreamState }
export { appendOrStart, empty, finishAll, parseToolInput }
