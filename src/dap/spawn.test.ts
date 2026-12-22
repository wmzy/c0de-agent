import { describe, expect, it } from 'vitest'
import { createDebugSpawn, resolveAdapterCommand } from './spawn.js'

describe('resolveAdapterCommand', () => {
  it('maps known adapter ids to their spawn commands', () => {
    expect(resolveAdapterCommand('node')).toEqual([
      'npx',
      ['-y', '@bloopai/js-debug-adapter-stdio', '--stdio'],
    ])
    expect(resolveAdapterCommand('python')).toEqual(['python3', ['-m', 'debugpy.adapter']])
    expect(resolveAdapterCommand('go')).toEqual(['dlv', ['dap']])
    expect(resolveAdapterCommand('lldb')).toEqual(['lldb-dap', []])
  })

  it('treats unknown adapter ids as executable names', () => {
    expect(resolveAdapterCommand('my-adapter')).toEqual(['my-adapter', []])
  })
})

describe('createDebugSpawn', () => {
  it('spawns the mapped command and wraps stdio in a DAP transport', () => {
    const overrides: Record<string, [string, string[]]> = {
      test: ['echo', ['hi']],
    }
    const spawn = createDebugSpawn(overrides)
    const transport = spawn({ adapter: 'test', program: '/tmp/p' })
    expect(typeof transport.write).toBe('function')
    expect(typeof transport.onData).toBe('function')
    expect(typeof transport.onClose).toBe('function')
    expect(typeof transport.close).toBe('function')
    transport.close()
  })

  it('falls back to the adapter id as command for unknown adapters', () => {
    const spawn = createDebugSpawn()
    const transport = spawn({ adapter: '__definitely_not_a_real_binary__', program: '/tmp/p' })
    expect(transport).toBeTruthy()
    transport.close()
  })

  it('survives EPIPE when writing to a debug adapter whose stdin was closed', async () => {
    const script =
      'const fs=require("fs");fs.closeSync(0);process.stdout.write("READY\\n");setInterval(()=>{},1000)'
    const spawn = createDebugSpawn({ test: [process.execPath, ['-e', script]] })
    const transport = spawn({ adapter: 'test', program: '/tmp/p' })
    await new Promise((r) => setTimeout(r, 300))
    transport.write('initialize\n')
    await new Promise((r) => setTimeout(r, 200))
    transport.close()
  })
})
