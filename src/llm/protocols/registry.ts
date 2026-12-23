import { openAICompatProtocol } from './openai-compat.js'
import type { ProtocolModule } from './types.js'

const DEFAULT_PROTOCOL = 'openai-compat'

const protocols = new Map<string, ProtocolModule>([
  [DEFAULT_PROTOCOL, openAICompatProtocol],
  ['openai', openAICompatProtocol],
])

function registerProtocol(name: string, module: ProtocolModule): void {
  const key = name.trim()
  if (key.length === 0) throw new Error('LLM protocol name must be non-empty')
  protocols.set(key, module)
}

function hasProtocol(name: string): boolean {
  return protocols.has(name)
}

function protocolFor(name: string): ProtocolModule {
  const module = protocols.get(name)
  if (module === undefined) {
    throw new Error(`Unknown LLM protocol: ${name}`)
  }
  return module
}

function listProtocols(): string[] {
  return Array.from(protocols.keys()).sort()
}

export { DEFAULT_PROTOCOL, hasProtocol, listProtocols, protocolFor, registerProtocol }
