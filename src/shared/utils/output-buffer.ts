const DEFAULT_HEAD_BYTES = 8 * 1024
const DEFAULT_TAIL_BYTES = 32 * 1024

type HeadTailSnapshot = {
  text: string
  truncated: boolean
  totalBytes: number
  omittedBytes: number
}

type HeadTailBuffer = {
  append: (chunk: Buffer | string) => void
  snapshot: () => HeadTailSnapshot
}

function readRing(buf: Buffer, start: number, len: number): Buffer {
  if (len <= 0) return Buffer.alloc(0)
  if (len >= buf.length) return buf
  const end = start + len
  if (end <= buf.length) return buf.subarray(start, end)
  return Buffer.concat([buf.subarray(start), buf.subarray(0, end - buf.length)])
}

function createHeadTailBuffer(
  opts: { headBytes?: number; tailBytes?: number } = {},
): HeadTailBuffer {
  const headBytes = opts.headBytes ?? DEFAULT_HEAD_BYTES
  const tailBytes = opts.tailBytes ?? DEFAULT_TAIL_BYTES
  const head = Buffer.alloc(headBytes)
  let headLen = 0
  const tail = Buffer.alloc(tailBytes)
  let tailStart = 0
  let tailLen = 0
  let totalBytes = 0

  const appendTail = (chunk: Buffer): void => {
    if (chunk.length === 0) return
    if (chunk.length >= tailBytes) {
      chunk.copy(tail, 0, chunk.length - tailBytes)
      tailStart = 0
      tailLen = tailBytes
      return
    }
    const writePos = (tailStart + tailLen) % tailBytes
    const firstWrite = Math.min(chunk.length, tailBytes - writePos)
    chunk.copy(tail, writePos, 0, firstWrite)
    if (firstWrite < chunk.length) chunk.copy(tail, 0, firstWrite)
    const overflow = tailLen + chunk.length - tailBytes
    if (overflow > 0) {
      tailStart = (tailStart + overflow) % tailBytes
      tailLen = tailBytes
    } else {
      tailLen += chunk.length
    }
  }

  return {
    append(chunk) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      if (buf.length === 0) return
      totalBytes += buf.length
      if (headLen < headBytes) {
        const take = Math.min(buf.length, headBytes - headLen)
        buf.copy(head, headLen, 0, take)
        headLen += take
      }
      appendTail(buf)
    },
    snapshot() {
      if (totalBytes === 0) {
        return { text: '', truncated: false, totalBytes: 0, omittedBytes: 0 }
      }
      if (totalBytes <= headBytes) {
        return {
          text: head.subarray(0, headLen).toString('utf8'),
          truncated: false,
          totalBytes,
          omittedBytes: 0,
        }
      }
      const headText = head.subarray(0, headBytes).toString('utf8')
      if (totalBytes <= headBytes + tailBytes) {
        const need = totalBytes - headBytes
        const offset = (tailStart + (tailLen - need)) % tailBytes
        return {
          text: headText + readRing(tail, offset, need).toString('utf8'),
          truncated: false,
          totalBytes,
          omittedBytes: 0,
        }
      }
      const omittedBytes = totalBytes - headBytes - tailBytes
      const tailText = readRing(tail, tailStart, tailLen).toString('utf8')
      return {
        text: `${headText}\n[... ${omittedBytes} bytes of output omitted ...]\n${tailText}`,
        truncated: true,
        totalBytes,
        omittedBytes,
      }
    },
  }
}

export type { HeadTailBuffer, HeadTailSnapshot }
export { createHeadTailBuffer, DEFAULT_HEAD_BYTES, DEFAULT_TAIL_BYTES }
