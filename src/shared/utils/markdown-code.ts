export function stripMarkdownCode(text: string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let fence: { char: string; len: number } | null = null

  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (!fence) {
      if (m?.[1]) {
        const run = m[1]
        fence = { char: run[0] ?? '`', len: run.length }
      } else {
        out.push(line)
      }
      continue
    }
    const run = m?.[1]
    if (
      run &&
      run[0] === fence.char &&
      run.length >= fence.len &&
      line.slice(m[0].length).trim() === ''
    ) {
      fence = null
    }
  }

  return out.join('\n').replace(/(`+)([\s\S]*?)\1/g, '')
}
