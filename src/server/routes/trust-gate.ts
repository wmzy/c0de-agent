import type { Context } from 'hono'
import { loadConfigScopes } from '../../core/config.js'
import { resolveWorkflow } from '../../core/workflows/index.js'
import type { WorkflowRegistry } from '../../core/workflows/registry.js'
import type { WorkflowEntry } from '../../core/workflows/types.js'
import { getProject, type Project } from '../../project/project.js'
import {
  enrichProjectRiskWithGlobal,
  projectTrustCurrent,
  projectTrustNeeded,
} from '../../project/trust.js'
import { apiError } from '../middleware/error.js'
import type { ServerContext } from '../types.js'

async function projectTrustState(
  ctx: ServerContext,
  projectId: string,
): Promise<{ project: Project | null; trusted: boolean }> {
  const project = await getProject(ctx.db, projectId)
  if (!project) return { project: null, trusted: false }
  const trusted =
    project.trustedAt != null &&
    projectTrustCurrent(
      loadConfigScopes(project.worktree).project,
      project.trustedAt,
      project.riskFingerprint,
      project.worktree,
    )
  return { project, trusted }
}

export function projectDisplayName(project: Pick<Project, 'name' | 'worktree'>): string {
  return project.name ?? project.worktree
}

function trustGateResponse(
  c: Context,
  project: Project,
  opts?: { riskSurfaces?: string },
): Response | undefined {
  const scopes = loadConfigScopes(project.worktree)
  const risks = projectTrustNeeded(
    scopes.project,
    scopes.global,
    project.trustedAt,
    project.riskFingerprint,
    project.worktree,
  )
  if (risks.length === 0) return undefined
  const items = enrichProjectRiskWithGlobal(risks, scopes.global)
  const displayName = projectDisplayName(project)
  return apiError(
    c,
    409,
    'TRUST_REQUIRED',
    `项目「${displayName}」的项目配置（${opts?.riskSurfaces ?? '.c0de/config.json'}）包含需要你确认的风险项`,
    { projectId: project.id, projectName: displayName, items },
  )
}

function directoryTrustGateResponse(c: Context, directory: string): Response | undefined {
  const scopes = loadConfigScopes(directory)
  const risks = projectTrustNeeded(scopes.project, scopes.global, null, null, directory)
  if (risks.length === 0) return undefined
  return apiError(
    c,
    409,
    'TRUST_REQUIRED',
    `目录「${directory}」的项目配置（.c0de/config.json）包含需要你确认的风险项；` +
      '请先审查后执行 c0de trust <目录> --yes 显式信任',
    { items: enrichProjectRiskWithGlobal(risks, scopes.global) },
  )
}

async function resolveWorkflowEntry(
  ctx: ServerContext,
  opts: { name: string; registry: WorkflowRegistry; projectId: string | null | undefined },
): Promise<{ entry: WorkflowEntry | undefined; project: Project | null; trusted: boolean }> {
  let project: Project | null = null
  let trusted = false
  if (opts.projectId) {
    const st = await projectTrustState(ctx, opts.projectId)
    project = st.project
    trusted = st.trusted
  }
  const entry = await resolveWorkflow({
    name: opts.name,
    registry: opts.registry,
    projectDir: project?.worktree,
    projectTrusted: trusted,
  })
  return { entry, project, trusted }
}

export { directoryTrustGateResponse, projectTrustState, resolveWorkflowEntry, trustGateResponse }
