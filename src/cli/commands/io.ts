type WriteContext = {
  write?: (s: string) => void
}

function resolveWrite(ctx: WriteContext): (s: string) => void {
  return ctx.write ?? process.stdout.write.bind(process.stdout)
}

function resolveOutLine(ctx: { out?: (s: string) => void }): (s: string) => void {
  return ctx.out ?? ((s: string) => process.stdout.write(`${s}\n`))
}

function resolveStdout(ctx: { stdout?: (s: string) => void }): (s: string) => void {
  return ctx.stdout ?? process.stdout.write.bind(process.stdout)
}

function resolveStderr(ctx: { stderr?: (s: string) => void }): (s: string) => void {
  return ctx.stderr ?? process.stderr.write.bind(process.stderr)
}

export { resolveOutLine, resolveStderr, resolveStdout, resolveWrite }
