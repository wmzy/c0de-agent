type DAPConfig = {
  adapter: string
  program: string
  request?: 'launch' | 'attach'
  args?: string[]
  cwd?: string
  launchArgs?: Record<string, unknown>
}

type DAPSession = {
  id: string
  adapter: string
  program: string
  state: 'running' | 'paused' | 'stopped'
}

type Breakpoint = {
  file: string
  line: number
  condition?: string
}

type StackFrame = {
  id: number
  name: string
  file: string
  line: number
  column?: number
}

type Variable = {
  name: string
  value: string
  type?: string
  variablesReference?: number
}

type DebugStartInput = {
  adapter: string
  program: string
  args?: string[]
  cwd?: string
  stopOnEntry?: boolean
}

export type { Breakpoint, DAPConfig, DAPSession, DebugStartInput, StackFrame, Variable }
