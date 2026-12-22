import {
  apiErrorFromResponse,
  createApiClient,
  type ApiClient as SharedApiClient,
  ApiError as SharedApiError,
  appendQuery as sharedAppendQuery,
  withProjectId as sharedWithProjectId,
} from '@shared/api-client.js'
import type { APIError, ApiRequestInit, ApiRequestOptions } from '@shared/types/api.js'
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

const client = createApiClient({
  baseUrl: API_BASE,
  getToken: () => getAuthToken() ?? '',
  timeoutMs: 30_000,
  retries: 2,
  onUnauthorized: emitAuthRequired,
  networkErrorMessage: '网络请求失败，请确认 c0de 服务仍在运行后重试',
})

export type ApiClient = SharedApiClient

export function apiError(init: APIError): APIError {
  return new SharedApiError(init)
}

export async function responseToAPIError(response: Response): Promise<APIError> {
  const error = await apiErrorFromResponse(response)
  if (response.status === 401) emitAuthRequired()
  return error
}

function request<T>(
  url: string,
  method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<T> {
  return client.request<T>(url, {
    ...(method ? { method } : {}),
    ...(body !== undefined ? { body } : {}),
  })
}

export function fetchRaw(url: string, init: ApiRequestInit = {}): Promise<Response> {
  return client.fetchRaw(url, init)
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

export const appendQuery = sharedAppendQuery

export const withProjectId = sharedWithProjectId

export type { ApiRequestOptions }
export { API_BASE }
