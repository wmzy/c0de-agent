function generateId(): string {
  const c = globalThis.crypto
  return c && typeof c.randomUUID === 'function'
    ? c.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function now(): number {
  return Date.now()
}

export { generateId, now }
