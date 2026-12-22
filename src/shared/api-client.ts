import type { APIError, ApiRequestInit, ApiRequestOptions, HTTPMethod } from './types/api.js'

class ApiError extends Error {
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

function apiErrorFromBody(status: number, body: unknown, fallbackMessage: string): ApiError {
  const errBody = (
    body as
      | { error?: { code?: string; message?: string; details?: Record<string, unknown> } }
      | undefined
  )?.error
  const flat = body as { message?: string; code?: string } | undefined
  const code = errBody?.code ?? flat?.code
  return new ApiError({
    status,
    message: errBody?.message ?? flat?.message ?? fallbackMessage,
    ...(code ? { code } : {}),
    ...(errBody?.details ? { details: errBody.details } : {}),
  })
}

async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  let body: unknown
  try {
    const readable = typeof response.clone === 'function' ? response.clone() : response
    body = await readable.json()
  } catch {
    body = undefined
  }
  return apiErrorFromBody(response.status, body, response.statusText || `HTTP ${response.status}`)
}

type ApiClientOptions = {
  baseUrl?: string
  getToken?: () => string | null | undefined
  headers?: Record<string, string>
  timeoutMs?: number | null
  retries?: number
  retryDelayMs?: number
  fetch?: typeof fetch
  onUnauthorized?: () => void
  networkErrorMessage?: string
}

class ApiClient {
  private readonly options: ApiClientOptions

  constructor(options: ApiClientOptions = {}) {
    this.options = options
  }

  private resolveUrl(path: string): string {
    const base = this.options.baseUrl ?? ''
    if (!base) return path
    if (path.startsWith('http://') || path.startsWith('https://')) return path
    const left = base.endsWith('/') ? base.slice(0, -1) : base
    const right = path.startsWith('/') ? path : `/${path}`
    return `${left}${right}`
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...(this.options.headers ?? {}), ...(extra ?? {}) }
    const hasHeader = (name: string): boolean =>
      Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase())
    if (!hasHeader('Accept')) headers.accept = 'application/json'
    if (!hasHeader('Authorization')) {
      const token = this.options.getToken?.()
      if (token) headers.authorization = `Bearer ${token}`
    }
    return headers
  }

  private signalFor(opts: ApiRequestOptions): {
    signal?: AbortSignal
    timeoutMs: number | null
  } {
    const timeoutMs =
      opts.timeoutMs === undefined ? (this.options.timeoutMs ?? null) : opts.timeoutMs
    if (!timeoutMs || timeoutMs <= 0) return { signal: opts.signal, timeoutMs: null }
    const timeout = AbortSignal.timeout(timeoutMs)
    return {
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      timeoutMs,
    }
  }

  private doFetch(): typeof fetch {
    return this.options.fetch ?? globalThis.fetch
  }

  async fetchRaw(path: string, init: ApiRequestInit = {}): Promise<Response> {
    const headers = this.buildHeaders(init.headers)
    const method = init.method ?? 'GET'
    if (
      init.body !== undefined &&
      !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
    ) {
      headers['content-type'] = 'application/json'
    }
    const { signal } = this.signalFor(init)
    const fetchFn = this.doFetch()
    return fetchFn(this.resolveUrl(path), {
      method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(signal ? { signal } : {}),
    })
  }

  async request<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
    const method: HTTPMethod = init.method ?? 'GET'
    const retryableMethod = method === 'GET' || method === 'HEAD'
    const retries = retryableMethod ? Math.max(0, this.options.retries ?? 0) : 0
    const delay = this.options.retryDelayMs ?? 0
    let lastError: unknown

    for (let attempt = 0; attempt <= retries; attempt++) {
      const { signal, timeoutMs } = this.signalFor(init)
      try {
        const fetchFn = this.doFetch()
        const headers = this.buildHeaders(init.headers)
        if (
          init.body !== undefined &&
          !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
        ) {
          headers['content-type'] = 'application/json'
        }
        const response = await fetchFn(this.resolveUrl(path), {
          method,
          headers,
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          ...(signal ? { signal } : {}),
        })

        if (response.status === 204) return undefined as T

        if (!response.ok) {
          if (response.status >= 500 && retryableMethod && attempt < retries) {
            if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
            continue
          }
          const error = await apiErrorFromResponse(response)
          if (response.status === 401) this.options.onUnauthorized?.()
          throw error
        }

        const readable = typeof response.clone === 'function' ? response.clone() : response
        const text = await readable.text()
        if (text.length === 0) return undefined as T
        return JSON.parse(text) as T
      } catch (err) {
        if (err instanceof ApiError) throw err
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (init.signal?.aborted) throw err
          if (timeoutMs) {
            throw new ApiError({
              status: 0,
              code: 'TIMEOUT',
              message: `请求超时（${timeoutMs}ms）`,
            })
          }
          throw err
        }
        lastError = err
        if (retryableMethod && attempt < retries) {
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
          continue
        }
        throw new ApiError({
          status: 0,
          code: 'NETWORK',
          message:
            this.options.networkErrorMessage ?? '网络请求失败，请确认 c0de 服务仍在运行后重试',
        })
      }
    }
    if (lastError instanceof ApiError) throw lastError
    throw new ApiError({
      status: 0,
      code: 'NETWORK',
      message: this.options.networkErrorMessage ?? '网络请求失败，请确认 c0de 服务仍在运行后重试',
    })
  }

  get<T = unknown>(path: string, opts: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, { ...opts, method: 'GET' })
  }

  post<T = unknown>(path: string, body?: unknown, opts: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, {
      ...opts,
      method: 'POST',
      ...(body !== undefined ? { body } : {}),
    })
  }

  put<T = unknown>(path: string, body?: unknown, opts: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, {
      ...opts,
      method: 'PUT',
      ...(body !== undefined ? { body } : {}),
    })
  }

  patch<T = unknown>(path: string, body?: unknown, opts: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, {
      ...opts,
      method: 'PATCH',
      ...(body !== undefined ? { body } : {}),
    })
  }

  del<T = unknown>(path: string, opts: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, { ...opts, method: 'DELETE' })
  }
}

function createApiClient(options: ApiClientOptions = {}): ApiClient {
  return new ApiClient(options)
}

function appendQuery(
  path: string,
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    parts.push(`${key}=${encodeURIComponent(String(value))}`)
  }
  if (parts.length === 0) return path
  return `${path}${path.includes('?') ? '&' : '?'}${parts.join('&')}`
}

function withProjectId(path: string, projectId?: string): string {
  if (!projectId) return path
  return appendQuery(path, { projectId })
}

export type { ApiClient, ApiClientOptions, ApiRequestInit, ApiRequestOptions }
export {
  ApiError,
  apiErrorFromBody,
  apiErrorFromResponse,
  appendQuery,
  createApiClient,
  withProjectId,
}
