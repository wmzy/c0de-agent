type HTTPMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

type APIError = {
  status: number
  message: string
  code?: string
  details?: Record<string, unknown>
}

type ApiRequestOptions = {
  headers?: Record<string, string>
  signal?: AbortSignal
  timeoutMs?: number | null
}

type ApiRequestInit = ApiRequestOptions & {
  method?: HTTPMethod
  body?: unknown
}

export type { APIError, ApiRequestInit, ApiRequestOptions, HTTPMethod }
