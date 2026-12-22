import { createBuiltinWorkflows } from './builtins.js'
import { discoverGlobalWorkflows, discoverWorkflows } from './discovery.js'
import type { WorkflowEntry } from './types.js'

function createWorkflowRegistry() {
  const entries = new Map<string, WorkflowEntry>()

  return {
    register(entry: WorkflowEntry) {
      entries.set(entry.meta.name, entry)
    },
    get(name: string): WorkflowEntry | undefined {
      return entries.get(name)
    },
    list(): WorkflowEntry[] {
      return Array.from(entries.values())
    },
    has(name: string): boolean {
      return entries.has(name)
    },
    delete(name: string): boolean {
      return entries.delete(name)
    },
    clear() {
      entries.clear()
    },
  }
}

type WorkflowRegistry = ReturnType<typeof createWorkflowRegistry>

type RegistryPopulateOptions = {
  projectTrusted?: boolean
}

async function populateRegistry(
  registry: WorkflowRegistry,
  projectDir: string,
  opts: RegistryPopulateOptions = {},
): Promise<void> {
  for (const wf of await createBuiltinWorkflows()) {
    registry.register(wf)
  }
  for (const wf of await discoverGlobalWorkflows()) {
    registry.register(wf)
  }
  if (opts.projectTrusted) {
    for (const wf of await discoverWorkflows(projectDir)) {
      registry.register(wf)
    }
  }
}

async function createAndPopulateRegistry(
  projectDir: string,
  opts: RegistryPopulateOptions = {},
): Promise<WorkflowRegistry> {
  const registry = createWorkflowRegistry()
  await populateRegistry(registry, projectDir, opts)
  return registry
}

async function reloadRegistry(
  registry: WorkflowRegistry,
  projectDir: string,
  opts: RegistryPopulateOptions = {},
): Promise<void> {
  registry.clear()
  await populateRegistry(registry, projectDir, opts)
}

export type { WorkflowRegistry }
export { createAndPopulateRegistry, createWorkflowRegistry, reloadRegistry }
