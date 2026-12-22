import { existsSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { resolveGlobalConfigDir } from '../../core/config.js'
import { discoverWorkflows, saveWorkflow } from '../../core/workflows/index.js'
import { reloadRegistry, type WorkflowRegistry } from '../../core/workflows/registry.js'
import type { WorkflowEntry, WorkflowSource } from '../../core/workflows/types.js'
import {
  refreshProjectFingerprintBestEffort,
  resolveCwdProjectTrusted,
} from '../../project/index.js'
import { permissionTimeoutPauseReason } from '../../shared/permissions.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'
import { readJsonObject } from '../util/json-body.js'
import { getProjectOr404, projectNotFoundResponse } from '../util/project-guard.js'
import { resolveSessionScope } from '../util/session-scope.js'
import {
  projectDisplayName,
  projectTrustState,
  resolveWorkflowEntry,
  trustGateResponse,
} from './trust-gate.js'
import { createRestWorkflowEmitter, runWorkflowChannel } from './workflow-run.js'

function findBusyWorkflowByName(ctx: ServerContext, name: string): string | null {
  for (const busy of ctx.workflowBusyByScope.values()) {
    if (busy.startsWith('starting:')) {
      if (busy.slice('starting:'.length) === name) return busy
      continue
    }
    const run = ctx.agentManager.get(busy)
    if (!run) continue
    const meta = run.state.session.metadata as { workflowName?: unknown }
    if (meta?.workflowName === name) return busy
  }
  return null
}

async function reloadRegistryTrusted(
  ctx: ServerContext,
  registry: WorkflowRegistry,
): Promise<void> {
  await reloadRegistry(registry, ctx.cwd, {
    projectTrusted: await resolveCwdProjectTrusted(ctx.db, ctx.cwd),
  })
}

async function resolveProjectWorkflowFile(
  ctx: ServerContext,
  c: Context,
  name: string,
  projectId: string | undefined,
): Promise<{ baseDir: string; filePath: string; exists: boolean } | Response> {
  let baseDir = ctx.cwd
  if (projectId) {
    const found = await getProjectOr404(ctx.db, c, projectId)
    if (!found.ok) return found.response
    baseDir = found.project.worktree
  }
  const filePath = join(baseDir, '.c0de', 'workflows', `${name}.js`)
  return { baseDir, filePath, exists: existsSync(filePath) }
}

async function deleteWorkflowFileAndReload(
  ctx: ServerContext,
  c: Context,
  registry: WorkflowRegistry,
  name: string,
  filePath: string | null,
  projectBaseDir: string | null,
): Promise<Response> {
  if (filePath) {
    try {
      await unlink(filePath)
    } catch {
      return apiError(c, 500, 'DELETE_FAILED', `Failed to delete workflow file for "${name}"`)
    }
  }
  if (projectBaseDir) {
    await refreshProjectFingerprintBestEffort(ctx.db, projectBaseDir)
  }
  try {
    await reloadRegistryTrusted(ctx, registry)
  } catch {}
  return c.json({ ok: true })
}

function registryNotInitialized(c: Context): Response {
  return apiError(c, 500, 'NOT_INITIALIZED', 'Workflow registry not initialized')
}

function createWorkflowsRoute(ctx: ServerContext) {
  const app = new Hono()

  app.get('/', async (c) => {
    const registry = ctx.workflowRegistry
    if (!registry) {
      return c.json({ workflows: [] })
    }

    const byName = new Map<string, WorkflowEntry>()
    for (const entry of registry.list()) {
      byName.set(entry.meta.name, entry)
    }

    const overrides = new Map<string, WorkflowSource>()
    const projectId = c.req.query('projectId')
    let trustRequired = false
    if (projectId) {
      const { project, trusted } = await projectTrustState(ctx, projectId)
      if (project && !trusted) {
        trustRequired = true
      } else if (project && trusted) {
        const projectWorkflows = await discoverWorkflows(project.worktree)
        for (const wf of projectWorkflows) {
          const prev = byName.get(wf.meta.name)
          if (prev && prev.source !== 'project') overrides.set(wf.meta.name, prev.source)
          byName.set(wf.meta.name, wf)
        }
      }
    }

    const workflows = Array.from(byName.values()).map((entry) => ({
      name: entry.meta.name,
      description: entry.meta.description,
      argsHint: entry.meta.argsHint,
      phases: entry.meta.phases,
      source: entry.source,
      overrides: overrides.get(entry.meta.name) ?? null,
    }))
    return c.json({ workflows, ...(trustRequired ? { trustRequired } : {}) })
  })

  app.post('/', async (c) => {
    const registry = ctx.workflowRegistry
    if (!registry) {
      return registryNotInitialized(c)
    }

    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const { name, source, target, projectId, overwrite } = parsed.body as {
      name?: string
      source?: string
      target?: 'project' | 'user'
      projectId?: string
      overwrite?: boolean
    }

    if (!name || typeof name !== 'string') {
      return apiError(c, 400, 'BAD_REQUEST', 'Missing required field: name')
    }
    if (!source || typeof source !== 'string') {
      return apiError(c, 400, 'BAD_REQUEST', 'Missing required field: source')
    }
    if (target !== 'project' && target !== 'user') {
      return apiError(c, 400, 'BAD_REQUEST', 'Missing or invalid field: target (project|user)')
    }

    let saveDir = ctx.cwd
    if (target === 'project') {
      if (projectId) {
        const st = await projectTrustState(ctx, projectId)
        if (!st.project) {
          return projectNotFoundResponse(c)
        }
        if (!st.trusted) {
          return (
            trustGateResponse(c, st.project, {
              riskSurfaces: '.c0de/config.json 或 .c0de/workflows',
            }) ??
            apiError(
              c,
              409,
              'TRUST_REQUIRED',
              `项目「${projectDisplayName(st.project)}」未信任（或信任后配置漂移），请先信任项目再创建工作流`,
            )
          )
        }
        saveDir = st.project.worktree
      } else if (!(await resolveCwdProjectTrusted(ctx.db, ctx.cwd))) {
        return apiError(
          c,
          409,
          'TRUST_REQUIRED',
          'serve 启动目录的项目未信任（或信任后配置漂移）——项目级工作流是仓库自带的任意代码执行面，请先信任项目再创建工作流',
        )
      }
    }

    const targetFilePath = join(
      target === 'project' ? join(saveDir, '.c0de') : resolveGlobalConfigDir(),
      'workflows',
      `${name}.js`,
    )
    if (existsSync(targetFilePath) && overwrite !== true) {
      return apiError(
        c,
        409,
        'ALREADY_EXISTS',
        `工作流 "${name}" 已存在（${target === 'project' ? '项目' : '用户'}级）——覆盖会替换其内容。` +
          '确认覆盖请使用「编辑」该工作流，或改用 /workflow create --yes',
      )
    }

    const result = await saveWorkflow(name, source, target, saveDir)
    if (!result.ok) {
      return apiError(c, 400, 'SAVE_FAILED', result.error)
    }

    await refreshProjectFingerprintBestEffort(ctx.db, saveDir)

    await reloadRegistryTrusted(ctx, registry)

    const entry = registry.get(name)
    return c.json({
      ok: true,
      name: result.meta.name,
      description: result.meta.description,
      filePath: result.filePath,
      phases: entry?.meta.phases,
      source: entry?.source ?? 'project',
    })
  })

  app.get('/:name', async (c) => {
    const name = c.req.param('name')
    const registry = ctx.workflowRegistry
    if (!registry) {
      return registryNotInitialized(c)
    }

    const { entry } = await resolveWorkflowEntry(ctx, {
      name,
      registry,
      projectId: c.req.query('projectId'),
    })

    if (!entry) {
      return apiError(c, 404, 'NOT_FOUND', `Workflow "${name}" not found`)
    }
    return c.json({
      name: entry.meta.name,
      description: entry.meta.description,
      argsHint: entry.meta.argsHint,
      phases: entry.meta.phases,
      source: entry.source,
      sourceCode: entry.sourceCode,
    })
  })

  app.post('/:name/run', async (c) => {
    const name = c.req.param('name')
    const registry = ctx.workflowRegistry
    if (!registry) {
      return registryNotInitialized(c)
    }
    let agentCwd = ctx.cwd
    const { entry, project } = await resolveWorkflowEntry(ctx, {
      name,
      registry,
      projectId: c.req.query('projectId'),
    })
    if (project) {
      agentCwd = project.worktree
      const gate = trustGateResponse(c, project, {
        riskSurfaces: '.c0de/config.json 或 .c0de/workflows',
      })
      if (gate) return gate
    }

    if (!entry) {
      return apiError(c, 404, 'NOT_FOUND', `Workflow "${name}" not found`)
    }

    const parsed = await readJsonObject(c)
    if (!parsed.ok) return parsed.response
    const args = typeof parsed.body.args === 'string' ? parsed.body.args : ''

    const sessionScope = resolveSessionScope(ctx, {
      cwd: agentCwd,
      registryKey: project?.id,
    })
    const sessionConfig = sessionScope.config
    const sessionDefaultMode = sessionScope.projectScope?.permission?.defaultMode
    const sessionRegistry = sessionScope.registry

    return runWorkflowChannel(ctx, {
      c,
      registry,
      name,
      entry,
      args,
      cwd: agentCwd,
      projectId: project?.id ?? undefined,
      sessionConfig,
      sessionDefaultMode,
      sessionRegistry,
      tryAcquireBusyMessage: '该会话已有进行中的工作流执行',
      permissionPauseReason: permissionTimeoutPauseReason('工作流'),
      createEmitter: createRestWorkflowEmitter,
    })
  })

  app.delete('/:name', async (c) => {
    const name = c.req.param('name')

    if (!/^[a-z0-9-]+$/.test(name)) {
      return apiError(c, 400, 'BAD_REQUEST', `Invalid workflow name "${name}"`)
    }

    const registry = ctx.workflowRegistry
    if (!registry) {
      return registryNotInitialized(c)
    }
    const registryEntry = registry.get(name)
    const projectId = c.req.query('projectId')
    const target = c.req.query('target')

    const busyRun = findBusyWorkflowByName(ctx, name)
    if (busyRun) {
      const runLabel = busyRun.startsWith('starting:') ? '启动中' : `会话 ${busyRun}`
      return apiError(
        c,
        409,
        'RUN_ACTIVE',
        `工作流 "${name}" 正在运行（${runLabel}），请先中止该运行再删除`,
      )
    }

    if (target === 'project') {
      const resolved = await resolveProjectWorkflowFile(ctx, c, name, projectId)
      if (resolved instanceof Response) return resolved
      if (!resolved.exists) {
        return apiError(
          c,
          404,
          'NOT_FOUND',
          `项目级工作流 "${name}" 不存在（${join(resolved.baseDir, '.c0de', 'workflows')}）`,
        )
      }
      return deleteWorkflowFileAndReload(
        ctx,
        c,
        registry,
        name,
        resolved.filePath,
        resolved.baseDir,
      )
    }

    if (target === 'user') {
      const userEntry = registryEntry?.source === 'user' ? registryEntry : undefined
      if (!userEntry?.filePath) {
        return apiError(c, 404, 'NOT_FOUND', `用户级工作流 "${name}" 不存在`)
      }
      return deleteWorkflowFileAndReload(ctx, c, registry, name, userEntry.filePath, null)
    }

    let projectTarget: { baseDir: string; filePath: string } | null = null
    if (projectId) {
      const resolved = await resolveProjectWorkflowFile(ctx, c, name, projectId)
      if (resolved instanceof Response) return resolved
      if (resolved.exists) {
        projectTarget = { baseDir: resolved.baseDir, filePath: resolved.filePath }
      }
    }
    const projectFilePath = projectTarget?.filePath ?? null

    if (!projectFilePath && !registryEntry) {
      return apiError(c, 404, 'NOT_FOUND', `Workflow "${name}" not found`)
    }
    if (!projectFilePath && registryEntry?.source === 'builtin') {
      return apiError(c, 400, 'BAD_REQUEST', 'Cannot delete builtin workflow')
    }

    return deleteWorkflowFileAndReload(
      ctx,
      c,
      registry,
      name,
      projectFilePath ?? registryEntry?.filePath ?? null,
      projectTarget?.baseDir ?? null,
    )
  })

  return app
}

export { createWorkflowsRoute }
