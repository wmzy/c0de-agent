import { readFileSync } from 'node:fs'

type UpdateCheckResult = {
  hasUpdate: boolean
  currentVersion: string
  latestVersion: string
  releaseNotes?: string
  checkError?: boolean
}

type CheckOptions = {
  fetchImpl?: typeof fetch
  packageName?: string
  currentVersion?: string
  registryUrl?: string
}

export const DEFAULT_PACKAGE = 'c0de-agent'
const DEFAULT_VERSION = '0.1.0'
const DEFAULT_REGISTRY = 'https://registry.npmjs.org'

function getCurrentVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'),
    ) as { version?: unknown }
    if (typeof pkg.version === 'string' && pkg.version.length > 0) return pkg.version
  } catch {}
  return DEFAULT_VERSION
}

function parseSemver(v: string): { core: number[]; prerelease: string[] } | null {
  const cleaned = v.trim().replace(/^v/, '')
  const noBuild = cleaned.replace(/\+.*$/, '')
  const dash = noBuild.indexOf('-')
  const coreStr = dash === -1 ? noBuild : noBuild.slice(0, dash)
  const coreParts = coreStr.split('.')
  if (coreParts.length !== 3 || coreParts.some((p) => !/^\d+$/.test(p))) return null
  return {
    core: coreParts.map(Number),
    prerelease: dash === -1 ? [] : noBuild.slice(dash + 1).split('.'),
  }
}

function comparePrerelease(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xNum = /^\d+$/.test(x) ? Number(x) : null
    const yNum = /^\d+$/.test(y) ? Number(y) : null
    if (xNum !== null && yNum !== null) {
      if (xNum !== yNum) return xNum < yNum ? -1 : 1
    } else if (xNum !== null) {
      return -1
    } else if (yNum !== null) {
      return 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) {
    const x = pa.core[i] ?? 0
    const y = pb.core[i] ?? 0
    if (x < y) return -1
    if (x > y) return 1
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0
  if (pa.prerelease.length === 0) return 1
  if (pb.prerelease.length === 0) return -1
  return comparePrerelease(pa.prerelease, pb.prerelease)
}

async function checkForUpdate(opts: CheckOptions = {}): Promise<UpdateCheckResult> {
  const pkg = opts.packageName ?? DEFAULT_PACKAGE
  const current = opts.currentVersion ?? getCurrentVersion()
  const registry = opts.registryUrl ?? DEFAULT_REGISTRY
  const fetchImpl = opts.fetchImpl ?? fetch

  const result: UpdateCheckResult = {
    hasUpdate: false,
    currentVersion: current,
    latestVersion: current,
  }

  try {
    const res = await fetchImpl(`${registry}/${pkg}/latest`, {
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) {
      result.checkError = true
      return result
    }
    const data = (await res.json()) as { version?: string }
    if (!data.version) {
      result.checkError = true
      return result
    }
    result.latestVersion = data.version
    result.hasUpdate = compareSemver(current, data.version) < 0
  } catch {
    result.checkError = true
  }
  return result
}

export type { CheckOptions, UpdateCheckResult }
export { checkForUpdate, compareSemver, getCurrentVersion }
