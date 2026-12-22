import { afterEach, describe, expect, it, vi } from 'vitest'
import { failedSendReason } from '@/hooks/failedSendReason.js'

const payload = { text: 'hi', prompt: [], images: [], files: [] }

afterEach(() => {
  failedSendReason.delete('p1')
  sessionStorage.clear()
})

describe('failedSendReason', () => {
  it('take 消费后再次读取为 null（一次性）', () => {
    failedSendReason.set('p1', { reason: '未配置 Provider', payload })
    expect(failedSendReason.take('p1')?.reason).toBe('未配置 Provider')
    expect(failedSendReason.take('p1')).toBeNull()
  })

  it('内存 Map 丢失（页面刷新）时从 sessionStorage 读回', async () => {
    vi.resetModules()
    const { failedSendReason: fresh } = await import('@/hooks/failedSendReason.js')
    sessionStorage.setItem(
      'c0de-agent:failedSend:p1',
      JSON.stringify({ reason: '连接中断', payload }),
    )
    expect(fresh.take('p1')?.reason).toBe('连接中断')
    expect(fresh.take('p1')).toBeNull()
    expect(sessionStorage.getItem('c0de-agent:failedSend:p1')).toBeNull()
  })

  it('payload 原样带回（文本与文件引用）', () => {
    failedSendReason.set('p1', {
      reason: 'x',
      payload: { text: '带引用的消息', prompt: [], images: [], files: ['src/a.ts'] },
    })
    expect(failedSendReason.take('p1')?.payload.files).toEqual(['src/a.ts'])
  })
})
