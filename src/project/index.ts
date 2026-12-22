import { loadConfigScopes } from '../core/config.js'
import type { DB } from '../db/client.js'
import {
  enforceProjectTrust,
  fromDirectory,
  getByDirectory,
  getProject,
  listProjects,
  relocateProject,
  trustProject,
  updateProjectName,
} from './project.js'
import { projectTrustCurrent } from './trust.js'

async function resolveCwdProjectTrusted(db: DB, cwd: string): Promise<boolean> {
  try {
    const p = await getByDirectory(db, cwd)
    if (p?.trustedAt != null) {
      return projectTrustCurrent(loadConfigScopes(cwd).project, p.trustedAt, p.riskFingerprint, cwd)
    }
  } catch {}
  return false
}

async function refreshTrustedProjectFingerprint(db: DB, dir: string): Promise<boolean> {
  const p = await getByDirectory(db, dir)
  if (p?.trustedAt == null) return false
  const refreshed = (await trustProject(db, p.id)) ?? p
  return projectTrustCurrent(
    loadConfigScopes(dir).project,
    refreshed.trustedAt,
    refreshed.riskFingerprint,
    dir,
  )
}

export async function refreshProjectFingerprintBestEffort(db: DB, dir: string): Promise<void> {
  try {
    await refreshTrustedProjectFingerprint(db, dir)
  } catch {}
}

export type { Project } from './project.js'
export type { ResolvedProject } from './resolve.js'
export { findGitRoot, resolveProject } from './resolve.js'
export {
  enforceProjectTrust,
  fromDirectory,
  getByDirectory,
  getProject,
  listProjects,
  refreshTrustedProjectFingerprint,
  relocateProject,
  resolveCwdProjectTrusted,
  trustProject,
  updateProjectName,
}
