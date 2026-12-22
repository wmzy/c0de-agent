export type TrackedInput = {
  text: string
  commands: string[]
}

function isSequenceFinal(ch: string): boolean {
  return ch >= '\x40' && ch <= '\x7e'
}

export function trackCommandInput(current: string, data: string): TrackedInput {
  let buf = current
  const commands: string[] = []
  let i = 0
  while (i < data.length) {
    const ch = data[i] ?? ''
    if (ch === '\r') {
      commands.push(buf)
      buf = ''
      i++
      continue
    }
    if (ch === '\x1b') {
      i++
      const kind = data[i]
      if (kind === '[' || kind === ']') {
        i++
        while (i < data.length) {
          const c = data[i] ?? ''
          if (kind === ']' && c === '\x07') {
            i++
            break
          }
          if (kind === ']' && c === '\x1b' && data[i + 1] === '\\') {
            i += 2
            break
          }
          if (kind === '[' && isSequenceFinal(c)) {
            i++
            break
          }
          if (kind === ']') {
            i++
            continue
          }
          i++
        }
        continue
      }
      if (kind === 'O' || kind === 'P') {
        i = Math.min(i + 2, data.length)
        continue
      }
      i = Math.min(i + 2, data.length)
      continue
    }
    if (ch === '\x7f' || ch === '\b') {
      buf = buf.slice(0, -1)
      i++
      continue
    }
    if (ch >= ' ' && ch !== '\x7f') {
      buf += ch
      i++
      continue
    }
    i++
  }
  return { text: buf, commands }
}
