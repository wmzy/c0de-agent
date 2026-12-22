type BashJobStatus = 'running' | 'exited'

type BashJobInfo = {
  jobId: string
  sessionId: string
  command: string
  cwd: string
  status: BashJobStatus
  exitCode: number | null
  signal?: string | null
  startedAt: number
  endedAt?: number
  error?: string
}

type BashJobReadResult = {
  job: BashJobInfo
  output: string
  truncated: boolean
  totalBytes: number
  omittedBytes: number
  logPath: string
}

type BashJobStartOptions = {
  sessionId: string
  command: string
  cwd: string
  env?: Record<string, string>
}

type BashJobs = {
  start: (opts: BashJobStartOptions) => BashJobInfo
  list: (sessionId?: string) => BashJobInfo[]
  get: (jobId: string) => BashJobInfo | undefined
  read: (jobId: string) => BashJobReadResult | undefined
  wait: (jobId: string, timeoutMs: number, signal?: AbortSignal) => Promise<BashJobInfo | undefined>
  kill: (jobId: string) => boolean
  dispose: () => void
}

export type { BashJobInfo, BashJobReadResult, BashJobStartOptions, BashJobStatus, BashJobs }
