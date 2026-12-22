import type { ChildProcessWithoutNullStreams } from 'node:child_process'

type WrapChildOptions = {
  childErrorLabel: string
  stdinErrorLabel: string
  stderrLabel: string
  unref?: boolean
}

function wrapChildProcess(
  child: ChildProcessWithoutNullStreams,
  opts: WrapChildOptions,
): {
  onData: (handler: (chunk: string) => void) => void
  onClose: (handler: () => void) => void
  write: (chunk: string | Uint8Array) => void
  close: () => void
} {
  if (opts.unref) child.unref()
  const dataHandlers: Array<(chunk: string) => void> = []
  const closeHandlers: Array<() => void> = []

  child.on('error', (err: Error) => {
    console.warn(`${opts.childErrorLabel}${err.message}`)
  })
  child.stdin.on('error', (err: Error) => {
    console.warn(`${opts.stdinErrorLabel}${err.message}`)
  })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    for (const h of dataHandlers) h(chunk)
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    process.stderr.write(`${opts.stderrLabel}${chunk}`)
  })
  child.on('close', () => {
    for (const h of closeHandlers) h()
  })

  return {
    onData: (handler) => dataHandlers.push(handler),
    onClose: (handler) => closeHandlers.push(handler),
    write: (chunk) => {
      if (!child.stdin.destroyed) child.stdin.write(chunk)
    },
    close: () => {
      if (!child.killed) child.kill()
    },
  }
}

export type { WrapChildOptions }
export { wrapChildProcess }
