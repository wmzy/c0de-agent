import * as ff from 'fetch-fun'
import type { APIError } from '@/types/index.js'
import { sessionSet, storageGet, storageSet } from '@/utils/storage.js'

const API_BASE = ''

const TOKEN_KEY = 'c0de-auth-token'

function bootstrapAuthToken(): void {
  if (typeof window === 'undefined') return
  try {
    const params = new URLSearchParams(window.location.search)
    const fromUrl = params.get('token')
    const injected = (window as { __C0DE_AUTH_TOKEN__?: string }).__C0DE_AUTH_TOKEN__
    const existing = storageGet(TOKEN_KEY)
    const rawToken = fromUrl ?? (existing ? null : (injected ?? ''))
    if (rawToken) {
      if (fromUrl) {
        params.delete('token')
        const qs = params.toString()
        const next = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
        window.history.replaceState(null, '', next)
      }
      storageSet(TOKEN_KEY, rawToken)
      if (typeof fetch !== 'function') return
      void fetch(`${API_BASE}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: rawToken,
          deviceName: `Browser (${navigator.platform ?? 'unknown'})`,
        }),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(String(res.status))
          const body = (await res.json()) as { deviceToken?: string; deviceName?: string }
          if (body.deviceToken) {
            storageSet(TOKEN_KEY, body.deviceToken)
            if (body.deviceName) {
              sessionSet('c0de-auth-registered', body.deviceName)
            }
            window.location.reload()
          }
        })
        .catch(() => {})
    }
  } catch {}
}

bootstrapAuthToken()

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null
  return storageGet(TOKEN_KEY)
}

function emitAuthRequired(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('c0de-auth-required'))
}

const client = ff
  .create({ baseUrl: API_BASE })
  .pipe(ff.header, 'content-type', 'application/json')
  .pipe(ff.header, 'accept', 'application/json')
  .pipe(ff.timeout, 30_000)
  .pipe(ff.totalTimeout, 120_000)
  .pipe(
    ff.use,
    ff.withAuth(() => getAuthToken() ?? '', 'Bearer'),
  )
  .pipe(ff.use, ff.withRetry(2, { methods: ['GET', 'HEAD'] }))

declare const apiBrand: unique symbol

export type ApiClient = ff.Options & ff.Pipe & { readonly [apiBrand]: never }

const api = client as unknown as ApiClient

class ApiErrorImpl extends Error {
  status: number
  code?: string
  details?: Record<string, unknown>

  constructor(init: APIError) {
    super(init.message)
    this.name = 'APIError'
    Object.defineProperty(this, 'message', {
      value: init.message,
      enumerable: true,
      writable: true,
      configurable: true,
    })
    this.status = init.status
    if (init.code !== undefined) this.code = init.code
    if (init.details !== undefined) this.details = init.details
  }
}

export function apiError(init: APIError): APIError {
  return new ApiErrorImpl(init) as APIError
}

async function toAPIError(e: ff.HTTPError): Promise<APIError> {
  let body: unknown = e.data
  if (body === undefined) {
    try {
      body = await e.response.clone().json()
    } catch {}
  }
  return apiErrorFromBody(e.status, body, e.response.statusText)
}

function apiErrorFromBody(status: number, body: unknown, fallbackMessage: string): APIError {
  const errBody = (
    body as
      | { error?: { code?: string; message?: string; details?: Record<string, unknown> } }
      | undefined
  )?.error
  const flat = body as { message?: string; code?: string } | undefined
  return apiError({
    status,
    message: errBody?.message ?? flat?.message ?? fallbackMessage,
    ...((errBody?.code ?? flat?.code) ? { code: (errBody?.code ?? flat?.code) as string } : {}),
    ...(errBody?.details ? { details: errBody.details } : {}),
  })
}

export async function responseToAPIError(response: Response): Promise<APIError> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  if (response.status === 401) emitAuthRequired()
  return apiErrorFromBody(response.status, body, response.statusText)
}

async function request<T>(
  url: string,
  method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<T> {
  let o = ff.url(api, url)
  if (method) o = ff.method(o, method)
  if (body !== undefined) o = ff.jsonBody(o, body)
  try {
    return await (ff.fetchJSON<T>(o) as Promise<T>)
  } catch (e) {
    if (e instanceof ff.HTTPError) {
      if (e.status === 401) emitAuthRequired()
      throw await toAPIError(e)
    }
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw apiError({
      status: 0,
      code: 'NETWORK',
      message: '网络请求失败，请确认 c0de 服务仍在运行后重试',
    })
  }
}

export function get<T = unknown>(url: string): Promise<T> {
  return request<T>(url)
}

export function post<T = unknown>(url: string, body?: unknown): Promise<T> {
  return request<T>(url, 'POST', body)
}

export function put<T = unknown>(url: string, body?: unknown): Promise<T> {
  return request<T>(url, 'PUT', body)
}

export function patch<T = unknown>(url: string, body?: unknown): Promise<T> {
  return request<T>(url, 'PATCH', body)
}

export function del<T = unknown>(url: string): Promise<T> {
  return request<T>(url, 'DELETE')
}

export function appendQuery(
  path: string,
  params: Record<string, string | undefined | null>,
): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    parts.push(`${key}=${encodeURIComponent(value)}`)
  }
  if (parts.length === 0) return path
  return `${path}${path.includes('?') ? '&' : '?'}${parts.join('&')}`
}

export function withProjectId(path: string, projectId?: string): string {
  if (!projectId) return path
  return appendQuery(path, { projectId })
}

export { API_BASE }
