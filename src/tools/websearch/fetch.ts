import { ProxyAgent, fetch as undiciFetch } from 'undici'

export function createFetch(): typeof fetch {
  const proxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy
  if (!proxy) return fetch
  const dispatcher = new ProxyAgent(proxy)
  return ((url: string | URL | Request, init?: RequestInit) =>
    undiciFetch(
      url as unknown as Parameters<typeof undiciFetch>[0],
      { ...init, dispatcher } as Parameters<typeof undiciFetch>[1],
    )) as typeof fetch
}
