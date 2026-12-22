import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { IGNORED_DIR_NAMES } from '../../shared/utils/path.js'

const skipIgnoredDirs = (name: string) => IGNORED_DIR_NAMES.has(name)

async function walkFiles(
  dir: string,
  opts: { skipDir: (name: string) => boolean },
  onFile: (fullPath: string, name: string) => Promise<void> | void,
): Promise<void> {
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (opts.skipDir(entry.name)) continue
      await walkFiles(join(dir, entry.name), opts, onFile)
    } else {
      await onFile(join(dir, entry.name), entry.name)
    }
  }
}

export { skipIgnoredDirs, walkFiles }
