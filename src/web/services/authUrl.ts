import { appendQuery } from '@/services/api.js'

export function appendAuthQuery(
  url: string,
  token: string | null | undefined,
  extra?: Record<string, string | number>,
): string {
  const params: Record<string, string> = {}
  if (token) params.token = token
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      params[key] = String(value)
    }
  }
  return appendQuery(url, params)
}
