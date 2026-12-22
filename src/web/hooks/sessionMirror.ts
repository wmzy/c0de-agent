import { parseStoredJson, sessionGet, sessionRemove, sessionSet } from '@/utils/storage.js'

export function createSessionMirror<T>(keyPrefix: string) {
  const values = new Map<string, T>()

  const loadFromStorage = (key: string): T | null => parseStoredJson<T>(sessionGet(keyPrefix + key))

  const get = (key: string): T | undefined => {
    if (values.has(key)) return values.get(key)
    const fromStorage = loadFromStorage(key)
    if (fromStorage !== null) values.set(key, fromStorage)
    return fromStorage ?? undefined
  }

  const remove = (key: string): void => {
    values.delete(key)
    sessionRemove(keyPrefix + key)
  }

  return {
    set: (key: string, value: T): void => {
      values.set(key, value)
      sessionSet(keyPrefix + key, JSON.stringify(value))
    },
    get,
    take: (key: string): T | null => {
      const value = get(key) ?? null
      if (value === null) return null
      remove(key)
      return value
    },
    delete: remove,
  }
}
