import type { DAPTransport } from './protocol.js'
import type { DebugSpawn } from './session.js'
import { createProcessTransport } from './transport.js'
import type { DAPConfig } from './types.js'

const ADAPTER_COMMANDS: Record<string, [string, string[]]> = {
  node: ['npx', ['-y', '@bloopai/js-debug-adapter-stdio', '--stdio']],
  python: ['python3', ['-m', 'debugpy.adapter']],
  go: ['dlv', ['dap']],
  lldb: ['lldb-dap', []],
}

function lookupCommand(
  map: Record<string, [string, string[]]>,
  adapter: string,
): [string, string[]] {
  return map[adapter] ?? [adapter, []]
}

function resolveAdapterCommand(adapter: string): [string, string[]] {
  return lookupCommand(ADAPTER_COMMANDS, adapter)
}

function createDebugSpawn(overrides?: Record<string, [string, string[]]>): DebugSpawn {
  return (config: DAPConfig): DAPTransport => {
    const [command, args] = lookupCommand(overrides ?? ADAPTER_COMMANDS, config.adapter)
    const { transport } = createProcessTransport(command, args)
    return transport
  }
}

export { ADAPTER_COMMANDS, createDebugSpawn, resolveAdapterCommand }
