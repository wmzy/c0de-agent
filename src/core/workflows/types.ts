interface WorkflowMeta {
  name: string
  description: string
  argsHint?: string
  phases?: string[]
  timeout?: number
}

type WorkflowResult = {
  output?: string
  data?: unknown
}

type WorkflowAgentResult =
  { ok: true; output: string; data?: unknown } | { ok: false; error: string }

interface WorkflowUtils {
  glob: (pattern: string) => Promise<string[]>
  grep: (
    pattern: string,
    path?: string,
  ) => Promise<Array<{ path: string; line: number; text: string }>>
  read: (filePath: string, range?: { start: number; end: number }) => Promise<string>
  splitByDirectory: (
    rootDir: string,
    opts?: { depth?: number; ignore?: string[] },
  ) => Promise<Array<{ name: string; path: string; files: string[] }>>
  parseJsonArray: (results: WorkflowAgentResult[], key: string) => unknown[]
  parseJsonObjects: (results: WorkflowAgentResult[]) => unknown[]
}

interface WorkflowContext {
  project: { rootDir: string; name: string; gitBranch?: string }
  args: string
  runSubagent: (
    type: string,
    params: { assignment: string; description?: string; model?: string },
  ) => Promise<WorkflowAgentResult>
  runSubagents: (
    type: string,
    tasks: Array<{ assignment: string; description?: string; role?: string }>,
    context?: string,
  ) => Promise<WorkflowAgentResult[]>
  progress: (message: string, detail?: unknown) => void
  utils: WorkflowUtils
}

interface WorkflowModule {
  meta: WorkflowMeta
  default: (ctx: WorkflowContext) => Promise<WorkflowResult>
}

type WorkflowSource = 'builtin' | 'user' | 'project'

interface WorkflowEntry {
  meta: WorkflowMeta
  source: WorkflowSource
  filePath?: string
  execute: (ctx: WorkflowContext) => Promise<WorkflowResult>
  sourceCode?: string
}

export type {
  WorkflowAgentResult,
  WorkflowContext,
  WorkflowEntry,
  WorkflowMeta,
  WorkflowModule,
  WorkflowResult,
  WorkflowSource,
  WorkflowUtils,
}
