import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { errorMessage } from '../../shared/utils/string.js'
import { resolveGlobalConfigDir } from '../config.js'
import { getLogger } from '../logger.js'
import type { WorkflowEntry, WorkflowMeta, WorkflowModule, WorkflowSource } from './types.js'

const logger = getLogger('core.workflow')

const PROJECT_WORKFLOWS_DIR = '.c0de/workflows'

async function discoverFromDir(dirPath: string, source: WorkflowSource): Promise<WorkflowEntry[]> {
  const entries: WorkflowEntry[] = []

  let files: string[]
  try {
    const dirents = await readdir(dirPath)
    files = dirents.filter((f) => f.endsWith('.js'))
  } catch {
    return entries
  }

  for (const file of files) {
    const filePath = join(dirPath, file)
    try {
      const sourceCode = await readFile(filePath, 'utf-8')
      const fileUrl = pathToFileURL(filePath).href
      const mod = (await import(fileUrl)) as Partial<WorkflowModule>

      if (!mod.meta || typeof mod.default !== 'function') {
        logger.warn(`[workflow] skipping ${file}: missing meta or default export`)
        continue
      }

      const meta: WorkflowMeta = {
        ...mod.meta,
        name: mod.meta.name ?? basename(file, '.js'),
      }

      entries.push({
        meta,
        source,
        filePath,
        sourceCode,
        execute: mod.default,
      })
    } catch (e) {
      logger.warn(`[workflow] failed to load ${file}: ${errorMessage(e)}`)
    }
  }

  return entries
}

async function discoverWorkflows(projectDir: string): Promise<WorkflowEntry[]> {
  return discoverFromDir(join(projectDir, PROJECT_WORKFLOWS_DIR), 'project')
}

async function discoverGlobalWorkflows(): Promise<WorkflowEntry[]> {
  return discoverFromDir(join(resolveGlobalConfigDir(), 'workflows'), 'user')
}

const WORKFLOW_NAME_RE = /^[a-z0-9-]+$/

type SaveTarget = 'project' | 'user'

type SaveResult = { ok: true; filePath: string; meta: WorkflowMeta } | { ok: false; error: string }

async function saveWorkflow(
  name: string,
  source: string,
  target: SaveTarget = 'project',
  projectDir?: string,
): Promise<SaveResult> {
  if (!WORKFLOW_NAME_RE.test(name)) {
    return { ok: false, error: `Invalid workflow name "${name}": must match [a-z0-9-]+` }
  }

  const dir =
    target === 'project'
      ? join(projectDir ?? '.', PROJECT_WORKFLOWS_DIR)
      : join(resolveGlobalConfigDir(), 'workflows')

  await mkdir(dir, { recursive: true })
  const filePath = join(dir, `${name}.js`)
  await writeFile(filePath, source, 'utf-8')

  try {
    const fileUrl = pathToFileURL(filePath).href
    const mod = (await import(`${fileUrl}#${Date.now()}`)) as Partial<WorkflowModule>
    if (!mod.meta || typeof mod.default !== 'function') {
      await unlink(filePath)
      return { ok: false, error: 'Workflow source missing `export const meta` or default export' }
    }
    const meta: WorkflowMeta = { ...mod.meta, name: mod.meta.name ?? name }
    return { ok: true, filePath, meta }
  } catch (e) {
    await unlink(filePath)
    return {
      ok: false,
      error: `Failed to load workflow: ${errorMessage(e)}`,
    }
  }
}

export type { SaveResult, SaveTarget }
export { discoverGlobalWorkflows, discoverWorkflows, saveWorkflow }
