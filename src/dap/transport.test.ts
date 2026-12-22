import { describe, expect, it, vi } from 'vitest'
import { createProcessTransport } from './transport.js'

async function waitFor(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}

describe('createProcessTransport', () => {
  it('stderr 写满管道缓冲不阻塞 stdout 帧（子进程不再卡死），且输出透传到宿主 stderr', {
    timeout: 20_000,
  }, async () => {
    const body = JSON.stringify({ seq: 1, type: 'response', request_seq: 1, success: true })
    const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
    const script =
      `printf 'dap-stderr-marker\\n' >&2; ` +
      `for i in $(seq 1 5000); do printf '%1000s\\n' '' >&2; done; ` +
      `printf '${frame.replace(/'/g, `'\\''`)}'; sleep 30`
    const stderrSpy = vi.spyOn(process.stderr, 'write')
    const { transport } = createProcessTransport('bash', ['-c', script])
    try {
      const got: string[] = []
      transport.onData((chunk) => {
        got.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      })
      await waitFor(() => got.join('').includes('"request_seq":1'))
      expect(got.join('')).toContain(`Content-Length: ${Buffer.byteLength(body)}`)
      await waitFor(() =>
        stderrSpy.mock.calls.some((c) => String(c[0]).includes('dap-stderr-marker')),
      )
      expect(
        stderrSpy.mock.calls.some(
          (c) => String(c[0]).includes('[dap]') && String(c[0]).includes('dap-stderr-marker'),
        ),
      ).toBe(true)
    } finally {
      transport.close()
      stderrSpy.mockRestore()
    }
  })
})
