import type { AgentDefinition, AgentRegistry } from './types.js'

function createAgentRegistry(): AgentRegistry {
  const defs = new Map<string, AgentDefinition>()

  return {
    register(def) {
      defs.set(def.name, def)
    },
    get(name) {
      return defs.get(name)
    },
    list(mode) {
      const all = Array.from(defs.values())
      if (!mode) return all
      return all.filter((d) => d.mode === 'all' || d.mode === mode)
    },
    has(name) {
      return defs.has(name)
    },
  }
}

export { createAgentRegistry }
