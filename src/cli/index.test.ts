import { describe, expect, it, vi } from 'vitest'
import { getCurrentVersion } from '../update/version.js'
import {
  COMMANDS,
  dispatch,
  parseBudgetActionOption,
  renderCompletions,
  renderHelp,
} from './index.js'

describe('COMMANDS registry', () => {
  it('includes all builtin commands', () => {
    const names = COMMANDS.map((c) => c.name)
    expect(names).toEqual(
      expect.arrayContaining(['chat', 'serve', 'init', 'config', 'plugin', 'acp']),
    )
  })
})

describe('dispatch', () => {
  it('routes to serve when no args', async () => {
    let served = false
    await dispatch([], {
      runServe: async () => {
        served = true
      },
    })
    expect(served).toBe(true)
  })

  it('throws on unknown command', async () => {
    await expect(dispatch(['bogus'], {})).rejects.toThrow(/unknown command/i)
  })

  it('prints version for --version / -v', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await dispatch(['--version'])
      await dispatch(['-v'])
      expect(write).toHaveBeenNthCalledWith(1, `${getCurrentVersion()}\n`)
      expect(write).toHaveBeenNthCalledWith(2, `${getCurrentVersion()}\n`)
    } finally {
      write.mockRestore()
    }
  })

  it('prints help listing every COMMANDS name and description', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await dispatch(['--help'])
      const out = String(write.mock.calls[0]?.[0])
      for (const cmd of COMMANDS) {
        expect(out).toContain(cmd.name)
        expect(out).toContain(cmd.description)
      }
      expect(out).toContain('--help')
      expect(out).toContain('--version')
    } finally {
      write.mockRestore()
    }
  })

  it('prints shell completions containing all commands and a major flag', async () => {
    for (const shell of ['bash', 'zsh', 'fish']) {
      const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      try {
        await dispatch(['completions', shell])
        const out = String(write.mock.calls[0]?.[0])
        for (const cmd of COMMANDS) expect(out).toContain(cmd.name)
        expect(out.includes('--model') || out.includes('-l model')).toBe(true)
        expect(out.includes('--port') || out.includes('-l port')).toBe(true)
      } finally {
        write.mockRestore()
      }
    }
  })

  it('rejects unsupported completion shell', () => {
    expect(() => renderCompletions('powershell')).toThrow(/unsupported shell/)
  })
})

describe('renderHelp', () => {
  it('includes usage and version', () => {
    const out = renderHelp()
    expect(out).toContain('Usage: c0de [command] [options]')
    expect(out).toContain(getCurrentVersion())
  })
})

describe('parseBudgetActionOption', () => {
  it('maps warn/abort/pause and undefined', () => {
    expect(parseBudgetActionOption('warn')).toBe('warn')
    expect(parseBudgetActionOption('abort')).toBe('abort')
    expect(parseBudgetActionOption('pause')).toBe('abort')
    expect(parseBudgetActionOption(undefined)).toBeUndefined()
  })

  it('rejects unknown values with actionable error', () => {
    expect(() => parseBudgetActionOption('nope')).toThrow(/warn\|abort/)
  })
})
