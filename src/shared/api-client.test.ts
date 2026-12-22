import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  apiErrorFromBody,
  appendQuery,
  createApiClient,
  withProjectId,
} from './api-client.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function headerOf(init: RequestInit, name: string): string | undefined {
  const headers = init.headers as Record<string, string> | undefined
  if (!headers) return undefined
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? headers[key] : undefined
}

describe('shared api client', () => {
  it('joins baseUrl, sends bearer header and parses JSON', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const client = createApiClient({
      baseUrl: 'http://127.0.0.1:7310',
      getToken: () => 'tok-1',
      fetch: fetchMock as unknown as typeof fetch,
    })
    const result = await client.get<{ ok: boolean }>('/api/health')
    expect(result).toEqual({ ok: true })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:7310/api/health')
    expect(headerOf(init, 'authorization')).toBe('Bearer tok-1')
    expect(init.method).toBe('GET')
  })

  it('maps backend error bodies and flat errors to ApiError', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: 'NOT_FOUND', message: 'Session not found', details: { a: 1 } },
          }),
          { status: 404, statusText: 'Not Found' },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'flat' }), { status: 400 }))
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch })
    const first = await client.get('/api/sessions/x').catch((e: unknown) => e)
    expect(first).toBeInstanceOf(Error)
    expect(first).toMatchObject({ status: 404, code: 'NOT_FOUND', message: 'Session not found' })
    expect(JSON.parse(JSON.stringify(first))).toMatchObject({
      message: 'Session not found',
      status: 404,
    })
    const second = await client.post('/api/x', { a: 1 }).catch((e: unknown) => e)
    expect(second).toMatchObject({ status: 400, message: 'flat' })
    expect(apiErrorFromBody(500, undefined, 'Fallback').message).toBe('Fallback')
  })

  it('returns undefined for 204 and empty bodies', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }))
    const client = createApiClient({ fetch: fetchMock as unknown as typeof fetch })
    expect(await client.del('/api/x')).toBeUndefined()
    expect(await client.get('/api/x')).toBeUndefined()
  })

  it('retries GET on 5xx but never retries writes', async () => {
    let getCalls = 0
    const getFetch = vi.fn(async () => {
      getCalls++
      if (getCalls < 3) return new Response('boom', { status: 500 })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    const getClient = createApiClient({
      retries: 2,
      fetch: getFetch as unknown as typeof fetch,
    })
    expect(await getClient.get('/api/health')).toEqual({ ok: true })
    expect(getCalls).toBe(3)

    let postCalls = 0
    const postFetch = vi.fn(async () => {
      postCalls++
      return new Response('boom', { status: 500 })
    })
    const postClient = createApiClient({
      retries: 2,
      fetch: postFetch as unknown as typeof fetch,
    })
    await expect(postClient.post('/api/chat/abort', {})).rejects.toMatchObject({ status: 500 })
    expect(postCalls).toBe(1)
  })

  it('wraps network failures as NETWORK ApiError and fires onUnauthorized on 401', async () => {
    const networkClient = createApiClient({
      fetch: vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }) as unknown as typeof fetch,
      networkErrorMessage: '断网',
    })
    const err = await networkClient.get('/api/health').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 0, code: 'NETWORK', message: '断网' })

    const onUnauthorized = vi.fn()
    const authClient = createApiClient({
      onUnauthorized,
      fetch: vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'no' } }), {
            status: 401,
          }),
      ) as unknown as typeof fetch,
    })
    await expect(authClient.get('/api/health')).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).toHaveBeenCalledOnce()
  })

  it('builds query helpers', () => {
    expect(appendQuery('/api/x', { a: '1', b: undefined, c: '' })).toBe('/api/x?a=1')
    expect(appendQuery('/api/x?z=1', { a: '2' })).toBe('/api/x?z=1&a=2')
    expect(withProjectId('/api/x', 'p1')).toBe('/api/x?projectId=p1')
    expect(withProjectId('/api/x')).toBe('/api/x')
  })
})
