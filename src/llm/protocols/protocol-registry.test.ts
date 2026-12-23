import { describe, expect, it } from 'vitest'
import { chatStream } from '../provider.js'
import { createRegistry, registerProvider, resolveRoute } from '../registry.js'
import type { StreamEvent } from '../schema/events.js'
import { hasProtocol, protocolFor, registerProtocol } from './registry.js'
import type { ProtocolModule } from './types.js'

function fakeProtocol(name: string): ProtocolModule {
  return {
    protocol: name,
    createRoute: (config) => ({
      id: config.id,
      provider: config.provider,
      protocol: name,
      baseURL: config.baseURL,
      path: config.path ?? '/fake/stream',
      headers: config.headers ?? (() => ({})),
      auth: { type: 'bearer', apiKey: config.apiKey },
      defaults: config.defaults,
    }),
    buildBody: () => ({ fakeProtocol: name }),
    parseChunk: () => ({ chunk: true }),
    initialStepState: () => ({ started: false }),
    step: (state) => {
      if ((state as { started: boolean }).started) {
        return { state, events: [], done: true }
      }
      const events: StreamEvent[] = [
        { type: 'text-delta', id: 'text-1', text: `from-${name}` },
        { type: 'finish', reason: 'stop' },
      ]
      return { state: { started: true }, events, done: true }
    },
    finalizeStream: () => ({ events: [] }),
  }
}

describe('protocol registry', () => {
  it('registers openai-compat as the default and supports the openai alias', () => {
    expect(hasProtocol('openai-compat')).toBe(true)
    expect(hasProtocol('openai')).toBe(true)
    const primary = protocolFor('openai-compat')
    expect(primary.protocol).toBe('openai-compat')
    expect(protocolFor('openai')).toBe(primary)
  })

  it('registers and resolves custom protocol modules', () => {
    const module = fakeProtocol('custom-test')
    registerProtocol('custom-test', module)
    expect(hasProtocol('custom-test')).toBe(true)
    expect(protocolFor('custom-test')).toBe(module)
  })

  it('throws for unknown protocol names', () => {
    expect(() => protocolFor('missing-protocol')).toThrow(/Unknown LLM protocol/)
    expect(hasProtocol('missing-protocol')).toBe(false)
  })

  it('creates routes and drives streaming through the registered module', async () => {
    const module = fakeProtocol('fake-stream')
    registerProtocol('fake-stream', module)
    const registry = createRegistry()
    registerProvider(registry, {
      name: 'p',
      protocol: 'fake-stream',
      baseURL: 'https://fake.example',
      apiKey: 'k',
    })
    const resolved = resolveRoute(registry, 'p', 'm1')
    expect(resolved.route.protocol).toBe('fake-stream')
    expect(resolved.route.path).toBe('/fake/stream')

    const seen: Array<{ url: string; body: unknown }> = []
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init?.body)) })
      return new Response('data: {}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch

    const chunks = []
    for await (const chunk of chatStream(
      { registry, fetchImpl },
      { model: 'm1', messages: [{ role: 'user', content: 'hi' }], stream: true },
      { provider: 'p', model: 'm1' },
    )) {
      chunks.push(chunk)
    }
    expect(seen[0]?.url).toBe('https://fake.example/fake/stream')
    expect(seen[0]?.body).toEqual({ fakeProtocol: 'fake-stream' })
    expect(chunks.find((c) => c._tag === 'text')).toEqual({
      _tag: 'text',
      text: 'from-fake-stream',
    })
  })
})
