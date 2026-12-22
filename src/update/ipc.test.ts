import { type AddressInfo, createServer as createNetServer, type Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { confirmHandoff, createHandoffServer, requestHandoff } from './ipc.js'

function startHungServer(): Promise<{ port: number; close: () => void }> {
  const sockets = new Set<Socket>()
  const server = createNetServer((sock) => {
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () => {
          for (const sock of sockets) sock.destroy()
          server.close()
        },
      })
    })
  })
}

describe('handoff IPC', () => {
  it('new instance requests handoff, old instance handler invoked', async () => {
    const onHandoff = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(onHandoff)
    try {
      await requestHandoff(server.port)
      expect(onHandoff).toHaveBeenCalledTimes(1)
    } finally {
      await server.close()
    }
  })

  it('onHandoff error yields a non-ok response (requestHandoff rejects)', async () => {
    const onHandoff = vi.fn().mockRejectedValue(new Error('serialize failed'))
    const server = await createHandoffServer(onHandoff)
    try {
      await expect(requestHandoff(server.port)).rejects.toMatchObject({
        kind: 'http',
        status: 500,
      })
      expect(onHandoff).toHaveBeenCalled()
    } finally {
      await server.close()
    }
  })

  it('non-handoff path does not trigger onHandoff', async () => {
    const onHandoff = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(onHandoff)
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/other`, { method: 'POST' })
      expect(res.status).toBe(404)
      expect(onHandoff).not.toHaveBeenCalled()
    } finally {
      await server.close()
    }
  })

  it('requestHandoff on free port rejects with kind=connect (no old instance)', async () => {
    await expect(requestHandoff(59999)).rejects.toMatchObject({ kind: 'connect' })
  })

  it('expectedToken 不匹配时返回 401 且不触发 onHandoff', async () => {
    const onHandoff = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(onHandoff, { expectedToken: 'secret' })
    try {
      const resNo = await fetch(`http://127.0.0.1:${server.port}/handoff`, { method: 'POST' })
      expect(resNo.status).toBe(401)
      const resBad = await fetch(`http://127.0.0.1:${server.port}/handoff`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong' },
      })
      expect(resBad.status).toBe(401)
      expect(onHandoff).not.toHaveBeenCalled()
    } finally {
      await server.close()
    }
  })

  it('token 不匹配经 requestHandoff 抛 kind=http status=401（可区分错误形状）', async () => {
    const onHandoff = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(onHandoff, { expectedToken: 'secret' })
    try {
      await expect(requestHandoff(server.port, '127.0.0.1', 'wrong')).rejects.toMatchObject({
        kind: 'http',
        status: 401,
      })
      await expect(requestHandoff(server.port)).rejects.toMatchObject({
        kind: 'http',
        status: 401,
      })
    } finally {
      await server.close()
    }
  })

  it('expectedToken 匹配时正常 handoff', async () => {
    const onHandoff = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(onHandoff, { expectedToken: 'secret' })
    try {
      await requestHandoff(server.port, '127.0.0.1', 'secret')
      expect(onHandoff).toHaveBeenCalledTimes(1)
    } finally {
      await server.close()
    }
  })

  it('onHandoff 失败（500）且 exitAfterResponse 时不调度进程退出', async () => {
    const onHandoff = vi.fn().mockRejectedValue(new Error('serialize failed'))
    const server = await createHandoffServer(onHandoff, { exitAfterResponse: true })
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as unknown as typeof process.exit)
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/handoff`, { method: 'POST' })
      expect(res.status).toBe(500)
      await new Promise((r) => setTimeout(r, 350))
      expect(exitSpy).not.toHaveBeenCalled()
    } finally {
      exitSpy.mockRestore()
      await server.close()
    }
  })

  it('handoff 成功（200）且 exitAfterResponse 时延迟调度 process.exit(0)', async () => {
    const onHandoff = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(onHandoff, { exitAfterResponse: true })
    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as unknown as typeof process.exit)
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/handoff`, { method: 'POST' })
      expect(res.status).toBe(200)
      await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0))
    } finally {
      exitSpy.mockRestore()
      await server.close()
    }
  })

  it('POST /handoff-confirm 触发 onConfirm（两阶段交接第二阶段）', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(async () => {}, { onConfirm })
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/handoff-confirm`, {
        method: 'POST',
      })
      expect(res.status).toBe(200)
      await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    } finally {
      await server.close()
    }
  })

  it('confirmHandoff 向旧实例发起确认；旧实例不可达时静默（尽力而为）', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(async () => {}, { onConfirm })
    try {
      await confirmHandoff(server.port)
      await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
      await expect(confirmHandoff(1)).resolves.toBeUndefined()
    } finally {
      await server.close()
    }
  })

  it('handoff-confirm token 不匹配返回 401 且不触发 onConfirm', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const server = await createHandoffServer(async () => {}, {
      expectedToken: 'right-token',
      onConfirm,
    })
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/handoff-confirm`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token' },
      })
      expect(res.status).toBe(401)
      expect(onConfirm).not.toHaveBeenCalled()
    } finally {
      await server.close()
    }
  })

  it('旧实例接了连接不回包（handler 挂死）时 requestHandoff 超时而非永久阻塞', async () => {
    const hung = await startHungServer()
    try {
      await expect(requestHandoff(hung.port, '127.0.0.1', undefined, 100)).rejects.toMatchObject({
        kind: 'http',
      })
    } finally {
      hung.close()
    }
  })

  it('confirmHandoff 对挂死旧实例同样限时静默（不永久阻塞）', async () => {
    const hung = await startHungServer()
    try {
      await expect(confirmHandoff(hung.port, '127.0.0.1', undefined, 100)).resolves.toBeUndefined()
    } finally {
      hung.close()
    }
  })
})
