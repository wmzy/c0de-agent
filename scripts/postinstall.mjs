import { chmodSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

if (process.platform === 'darwin') {
  const require = createRequire(import.meta.url)
  const helper = join(
    dirname(require.resolve('node-pty')),
    '..',
    'prebuilds',
    `darwin-${process.arch}`,
    'spawn-helper',
  )
  if (existsSync(helper)) chmodSync(helper, 0o755)
}
