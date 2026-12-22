import type {
  ResolveResult,
  ToolDef,
  URLRegistry,
  URLResolveContext,
  URLResolver,
} from '../shared/types/tool.js'
import { errorMessage } from '../shared/utils/string.js'

function createURLRegistry(): URLRegistry {
  return { resolvers: new Map() }
}

function registerURLResolver(registry: URLRegistry, resolver: URLResolver): void {
  if (!registry.resolvers.has(resolver.scheme)) {
    registry.resolvers.set(resolver.scheme, resolver)
  }
}

function isURLPath(path: string): boolean {
  return parseScheme(path) !== null
}

function parseScheme(path: string): string | null {
  const idx = path.indexOf('://')
  if (idx <= 0) return null
  const scheme = path.slice(0, idx)
  if (!/^[a-z0-9+.-]+$/i.test(scheme)) return null
  return scheme.toLowerCase()
}

type ResolverLookup =
  { _tag: 'ok'; scheme: string; resolver: URLResolver } | { _tag: 'error'; error: string }

function lookupResolver(registry: URLRegistry, url: string): ResolverLookup {
  const scheme = parseScheme(url)
  if (scheme === null) return { _tag: 'error', error: `Not a URL path: ${url}` }
  const resolver = registry.resolvers.get(scheme)
  if (!resolver) {
    return { _tag: 'error', error: `No resolver registered for scheme "${scheme}://"` }
  }
  return { _tag: 'ok', scheme, resolver }
}

async function settle(work: () => Promise<string>): Promise<ResolveResult> {
  try {
    return { _tag: 'ok', content: await work() }
  } catch (e) {
    return { _tag: 'error', error: errorMessage(e) }
  }
}

async function resolveURL(
  registry: URLRegistry,
  url: string,
  ctx: URLResolveContext,
): Promise<ResolveResult> {
  const target = lookupResolver(registry, url)
  if (target._tag === 'error') return target
  return settle(() => target.resolver.resolve(url, ctx))
}

async function writeURL(
  registry: URLRegistry,
  url: string,
  content: string,
  ctx: URLResolveContext,
): Promise<ResolveResult> {
  const target = lookupResolver(registry, url)
  if (target._tag === 'error') return target
  const { resolver, scheme } = target
  const write = resolver.write?.bind(resolver)
  if (!write) {
    return { _tag: 'error', error: `Scheme "${scheme}://" is read-only (no write channel)` }
  }
  return settle(() => write(url, content, ctx))
}

function splitToolSchemas(
  tools: ToolDef[],
  loadedNames: Iterable<string> = [],
): { exposed: ToolDef[]; discoverable: ToolDef[] } {
  const loaded = new Set(loadedNames)
  const exposed: ToolDef[] = []
  const discoverable: ToolDef[] = []
  for (const tool of tools) {
    if (!tool.discoverable || loaded.has(tool.name)) exposed.push(tool)
    else discoverable.push(tool)
  }
  return { exposed, discoverable }
}

export {
  createURLRegistry,
  isURLPath,
  parseScheme,
  registerURLResolver,
  resolveURL,
  splitToolSchemas,
  writeURL,
}
