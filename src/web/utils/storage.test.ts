import { afterEach, describe, expect, it, vi } from 'vitest'
import { storageGet, storageRemove, storageSet } from '@/utils/storage.js'

function denyStorage(): void {
  const deny = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError')
  }
  vi.spyOn(localStorage, 'getItem').mockImplementation(deny)
  vi.spyOn(localStorage, 'setItem').mockImplementation(deny)
  vi.spyOn(localStorage, 'removeItem').mockImplementation(deny)
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('storage helpers', () => {
  it('正常存储下读写删透传', () => {
    storageSet('k', 'v')
    expect(storageGet('k')).toBe('v')
    storageRemove('k')
    expect(storageGet('k')).toBeNull()
  })

  it('存储不可用时读返回 null、写删不抛错（降级为无持久化）', () => {
    denyStorage()
    expect(storageGet('k')).toBeNull()
    expect(() => storageSet('k', 'v')).not.toThrow()
    expect(() => storageRemove('k')).not.toThrow()
  })
})
