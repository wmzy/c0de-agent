import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { type IPty, spawn } from 'node-pty'
import type { WebSocket } from 'ws'
import type { PTYInfo } from '../../shared/types/terminal.js'
import { tailChars, truncateHead } from '../../shared/utils/string.js'

export type { PTYInfo }

interface PTYEntry {
  pty: IPty
  info: PTYInfo
  sockets: Set<WebSocket>
  scrollback: string
  integrationCleanup?: () => void
}

interface ShellIntegration {
  spawnArgs: string[]
  env: Record<string, string>
  cleanup: () => void
}

function setupShellIntegration(shell: string): ShellIntegration {
  const base = basename(shell)
  const mark = "printf '\\x1b]133;A\\x07'"

  if (base === 'bash') {
    const script = join(tmpdir(), `c0de-bash-${randomUUID()}.sh`)
    writeFileSync(
      script,
      [
        '[ -f /etc/bash.bashrc ] && source /etc/bash.bashrc',
        '[ -f ~/.bashrc ] && source ~/.bashrc',
        `__c0de_prompt_mark() { ${mark}; }`,
        'if [ -n "$PROMPT_COMMAND" ]; then',
        '  PROMPT_COMMAND=\'__c0de_prompt_mark;\'"$PROMPT_COMMAND"',
        'else',
        '  PROMPT_COMMAND=__c0de_prompt_mark',
        'fi',
      ].join('\n'),
    )
    return {
      spawnArgs: ['--init-file', script],
      env: {},
      cleanup: () => {
        try {
          unlinkSync(script)
        } catch {}
      },
    }
  }

  if (base === 'zsh') {
    const dir = join(tmpdir(), `c0de-zsh-${randomUUID()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, '.zshrc'),
      [
        '[ -f ~/.zshrc ] && source ~/.zshrc',
        `__c0de_prompt_mark() { ${mark}; }`,
        'autoload -Uz add-zsh-hook',
        'add-zsh-hook precmd __c0de_prompt_mark',
      ].join('\n'),
    )
    return {
      spawnArgs: [],
      env: { ZDOTDIR: dir },
      cleanup: () => {
        try {
          rmSync(dir, { recursive: true })
        } catch {}
      },
    }
  }

  return { spawnArgs: [], env: {}, cleanup: () => {} }
}

export interface CreatePTYOptions {
  cwd: string
  cols?: number
  rows?: number
  title?: string
  shell?: string
  projectId?: string
  id?: string
}

export function detectShell(): string {
  if (process.platform === 'win32') {
    return process.env.COMSPEC ?? 'cmd.exe'
  }
  return process.env.SHELL ?? userInfo().shell ?? '/bin/bash'
}

const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24
const MAX_COLS = 1000
const MAX_ROWS = 500
const MAX_TITLE_LEN = 100
const SCROLLBACK_MAX = 50_000

export function truncateTitle(title: string): string {
  const clean = title.replace(/[\r\n]/g, ' ').trim()
  return truncateHead(clean, MAX_TITLE_LEN, '…')
}

function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:,+@%=-]+$/.test(arg)) return arg
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

export function argvToCommand(argv: string[]): string {
  return argv.map(shellQuote).join(' ')
}

export function captureForegroundCommand(shellPid: number): string | null {
  if (process.platform !== 'linux') return null
  try {
    const childrenRaw = readFileSync(`/proc/${shellPid}/task/${shellPid}/children`, 'utf8')
    const children = childrenRaw.trim().split(/\s+/).filter(Boolean).map(Number)
    if (children.length !== 1) return null
    const cmdline = readFileSync(`/proc/${children[0]}/cmdline`, 'utf8')
    const argv = cmdline.split('\0').filter((s) => s.length > 0)
    if (argv.length === 0) return null
    return argvToCommand(argv)
  } catch {
    return null
  }
}

export class PTYManager {
  private entries = new Map<string, PTYEntry>()

  create(opts: CreatePTYOptions): PTYInfo {
    const id = opts.id ?? `pty_${randomUUID()}`
    const existing = this.entries.get(id)
    if (existing) return existing.info
    const clampDim = (v: number | undefined, dflt: number, max: number): number =>
      Math.min(max, Math.max(1, Number.isFinite(v) ? (v as number) : dflt))
    const cols = clampDim(opts.cols, DEFAULT_COLS, MAX_COLS)
    const rows = clampDim(opts.rows, DEFAULT_ROWS, MAX_ROWS)
    const shell = opts.shell ?? detectShell()
    const integration = setupShellIntegration(shell)

    const pty = spawn(shell, integration.spawnArgs, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: opts.cwd,
      env: {
        ...process.env,
        ...integration.env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
      },
    })

    const info: PTYInfo = {
      id,
      pid: pty.pid,
      title: truncateTitle(opts.title ?? shell),
      cols,
      rows,
      cwd: opts.cwd,
      shell,
      projectId: opts.projectId,
    }

    const entry: PTYEntry = {
      pty,
      info,
      sockets: new Set(),
      scrollback: '',
      integrationCleanup: integration.cleanup,
    }

    pty.onData((data) => {
      entry.scrollback += data
      if (entry.scrollback.length > SCROLLBACK_MAX) {
        entry.scrollback = tailChars(entry.scrollback, SCROLLBACK_MAX)
      }
      for (const ws of entry.sockets) {
        if (ws.readyState === ws.OPEN) {
          ws.send(data)
        }
      }
    })

    pty.onExit(({ exitCode }) => {
      for (const ws of entry.sockets) {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'exit', exitCode }))
          ws.close(1000, 'pty exited')
        }
      }
      try {
        entry.integrationCleanup?.()
      } catch {}
      this.entries.delete(id)
    })

    this.entries.set(id, entry)
    return info
  }

  private requireEntry(id: string): PTYEntry {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`PTY not found: ${id}`)
    return entry
  }

  write(id: string, data: string): void {
    const entry = this.requireEntry(id)
    entry.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.requireEntry(id)
    const c = Math.min(MAX_COLS, Math.max(1, cols))
    const r = Math.min(MAX_ROWS, Math.max(1, rows))
    entry.pty.resize(c, r)
    entry.info.cols = c
    entry.info.rows = r
  }

  setTitle(id: string, title: string): void {
    const entry = this.requireEntry(id)
    entry.info.title = truncateTitle(title)
  }

  kill(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    for (const ws of entry.sockets) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'exit', exitCode: 0 }))
        ws.close(1000, 'pty killed')
      }
    }
    try {
      entry.pty.kill()
    } catch {}
    entry.integrationCleanup?.()
    this.entries.delete(id)
  }

  get(id: string): PTYInfo | undefined {
    return this.entries.get(id)?.info
  }

  list(): PTYInfo[] {
    return [...this.entries.values()].map((e) => ({ ...e.info }))
  }

  attachWebSocket(id: string, ws: WebSocket): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false

    entry.sockets.add(ws)

    if (entry.scrollback) {
      ws.send(entry.scrollback)
    }

    ws.on('message', (data: Buffer | string) => {
      const text = typeof data === 'string' ? data : data.toString('utf8')
      try {
        entry.pty.write(text)
      } catch {}
    })

    ws.on('close', () => {
      entry.sockets.delete(ws)
    })

    ws.on('error', () => {
      entry.sockets.delete(ws)
    })

    return true
  }

  dispose(): void {
    for (const id of this.entries.keys()) {
      this.kill(id)
    }
  }
}
