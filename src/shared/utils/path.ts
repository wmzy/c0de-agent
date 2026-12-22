import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const IGNORED_DIR_NAMES: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  'dist',
  '.next',
  'build',
  '.turbo',
  '.cache',
])

function safeResolve(root: string, requestPath: string): string | null {
  const resolved = resolve(root, requestPath)
  const rel = relative(root, resolved)
  if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(root, rel) !== resolved) {
    return null
  }

  try {
    const rootReal = realpathSync(root)
    const probeReal = realpathOfNearestExisting(resolved)
    if (probeReal !== rootReal && !probeReal.startsWith(rootReal + sep)) return null
  } catch {}

  return resolved
}

function realpathOfNearestExisting(absPath: string, depth = 0): string {
  const tail: string[] = []
  let probe = absPath
  for (;;) {
    try {
      lstatSync(probe)
      break
    } catch {
      const parent = dirname(probe)
      if (parent === probe) return absPath
      tail.unshift(basename(probe))
      probe = parent
    }
  }
  try {
    const real = realpathSync(probe)
    return tail.length > 0 ? join(real, ...tail) : real
  } catch {
    if (depth >= 8) return absPath
    try {
      const target = resolve(dirname(probe), readlinkSync(probe))
      return realpathOfNearestExisting(tail.length > 0 ? join(target, ...tail) : target, depth + 1)
    } catch {
      return absPath
    }
  }
}

function displayPath(absolutePath: string, cwd: string): string {
  const rel = relative(cwd, absolutePath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : absolutePath
}

export { displayPath, IGNORED_DIR_NAMES, realpathOfNearestExisting, safeResolve }
