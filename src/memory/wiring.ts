import { buildRegistryFromConfig } from '../core/provider-registry.js'
import type { Registry } from '../llm/registry.js'
import type { Config } from '../shared/types/config.js'

export function createLazyRegistry(config: Config, getRegistry?: () => Registry): () => Registry {
  let ownRegistry: Registry | undefined
  return () => {
    if (getRegistry) return getRegistry()
    ownRegistry ??= buildRegistryFromConfig(config)
    return ownRegistry
  }
}

export interface SerialTaskRunner {
  submit: (task: () => Promise<unknown>, onError: (error: unknown) => void) => void
  flush: (timeoutMs?: number) => Promise<void>
}

export function createSerialRunner(): SerialTaskRunner {
  let inFlight: Promise<void> | undefined
  return {
    submit(task, onError) {
      const run = (inFlight ?? Promise.resolve())
        .then(task)
        .catch((error: unknown) => {
          onError(error)
        })
        .then(() => {
          if (inFlight === run) inFlight = undefined
        })
      inFlight = run
    },
    async flush(timeoutMs = 5000) {
      const pending = inFlight
      if (!pending) return
      let releaseBound: () => void
      const bound = new Promise<void>((resolve) => {
        releaseBound = resolve
      })
      const timer = setTimeout(() => releaseBound(), Math.max(0, timeoutMs))
      try {
        await Promise.race([pending, bound])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
