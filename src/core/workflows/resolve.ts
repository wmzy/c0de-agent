import { discoverWorkflows } from './discovery.js'
import type { WorkflowRegistry } from './registry.js'
import type { WorkflowEntry } from './types.js'

async function resolveWorkflow(opts: {
  name: string
  registry?: WorkflowRegistry | null
  projectDir?: string
  projectTrusted?: boolean
}): Promise<WorkflowEntry | undefined> {
  const { name, registry, projectDir, projectTrusted } = opts
  if (projectDir && projectTrusted) {
    const discovered = await discoverWorkflows(projectDir)
    const projectEntry = discovered.find((w) => w.meta.name === name)
    if (projectEntry) return projectEntry
  }
  return registry?.get(name)
}

export { resolveWorkflow }
