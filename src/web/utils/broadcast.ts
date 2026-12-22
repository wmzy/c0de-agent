export function broadcastOnChannel(name: string, msg: unknown): void {
  if (typeof window === 'undefined' || !('BroadcastChannel' in window)) return
  try {
    const ch = new BroadcastChannel(name)
    ch.postMessage(msg)
    ch.close()
  } catch {}
}

export function subscribeChannel<T>(name: string, handler: (msg: T) => void): () => void {
  if (typeof window === 'undefined' || !('BroadcastChannel' in window)) return () => {}
  const ch = new BroadcastChannel(name)
  ch.onmessage = (ev: MessageEvent<T>) => handler(ev.data)
  return () => ch.close()
}
