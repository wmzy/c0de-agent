import fuzzysort from 'fuzzysort'

function getFilename(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? ''
}

export function cleanPickerInput(value: string) {
  const first = (value ?? '').split(/\r?\n/)[0] ?? ''
  return first
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return !(code <= 0x1f || code === 0x7f)
    })
    .join('')
    .trim()
}

export function normalizePickerPath(input: string) {
  const value = input.replaceAll('\\', '/')
  if (value.startsWith('//') && !value.startsWith('///'))
    return `//${value.slice(2).replace(/\/+/g, '/')}`
  return value.replace(/\/+/g, '/')
}

export function normalizePickerDrive(input: string) {
  const value = normalizePickerPath(input)
  if (/^[A-Za-z]:$/.test(value)) return `${value}/`
  return value
}

export function trimPickerPath(input: string) {
  const value = normalizePickerDrive(input)
  if (value === '/' || value === '//' || /^[A-Za-z]:\/$/.test(value)) return value
  return value.replace(/\/+$/, '')
}

export function joinPickerPath(base: string | undefined, relative: string) {
  const root = trimPickerPath(base ?? '')
  const path = trimPickerPath(relative).replace(/^\/+/, '')
  if (!root) return path
  if (!path) return root
  if (root.endsWith('/')) return root + path
  return `${root}/${path}`
}

export function pickerRoot(input: string) {
  const value = normalizePickerDrive(input)
  if (value.startsWith('//')) {
    const [server, share] = value.slice(2).split('/')
    if (server && share) return `//${server}/${share}`
    return '//'
  }
  if (value.startsWith('/')) return '/'
  if (/^[A-Za-z]:\//.test(value)) return value.slice(0, 3)
  return ''
}

export function pickerParent(input: string) {
  const value = trimPickerPath(input)
  const root = pickerRoot(value)
  if (value === root) return value
  if (value === '/' || value === '//' || /^[A-Za-z]:\/$/.test(value)) return value
  const index = value.lastIndexOf('/')
  if (index < root.length) return root
  if (index <= 0) return '/'
  if (index === 2 && /^[A-Za-z]:/.test(value)) return value.slice(0, 3)
  return value.slice(0, index)
}

export function canonicalPickerPath(path: string) {
  const value = normalizePickerDrive(path)
  const root = pickerRoot(value)
  const parts = value.slice(root.length).split('/')
  const resolved = parts.reduce<string[]>((output, part) => {
    if (!part || part === '.') return output
    if (part === '..') {
      output.pop()
      return output
    }
    output.push(part)
    return output
  }, [])
  return joinPickerPath(root, resolved.join('/'))
}

export function pickerRelativePath(base: string | undefined, path: string) {
  if (!base) return
  const rootPath = canonicalPickerPath(base)
  const targetPath = canonicalPickerPath(path)
  const insensitive = /^[A-Za-z]:\//.test(rootPath) || rootPath.startsWith('//')
  const root = insensitive ? rootPath.toLowerCase() : rootPath
  const target = insensitive ? targetPath.toLowerCase() : targetPath
  if (target === root) return ''
  const prefix = root.endsWith('/') ? root : `${root}/`
  if (!target.startsWith(prefix)) return
  return targetPath.slice(prefix.length)
}

function pickerTilde(absolute: string, home: string) {
  const path = trimPickerPath(absolute)
  if (!home) return ''
  const root = trimPickerPath(home)
  if (/^[A-Za-z]:\//.test(root)) return ''
  if (path === root) return '~'
  if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`
  return ''
}

export function displayPickerPath(path: string, _input: string, home: string) {
  const value = trimPickerPath(path)
  if (/^[A-Za-z]:\//.test(trimPickerPath(home)) || /^[A-Za-z]:\//.test(value))
    return value.replaceAll('/', '\\')
  return pickerTilde(value, home) || value
}

export function pickerAbsoluteInput(input: string, home: string, current: string) {
  const value = normalizePickerDrive(input).replace(/^~(?=\/|$)/, normalizePickerDrive(home))
  const absolute = pickerRoot(value) ? value : joinPickerPath(current, value)
  return canonicalPickerPath(absolute)
}

export function currentPickerSuggestions<T>(
  result: { query: string; items: readonly T[] } | undefined,
  query: string,
) {
  if (result?.query !== query) return []
  return result.items
}

export function nextSuggestionIndex(current: number, delta: -1 | 1, count: number) {
  if (count === 0) return -1
  return (((current + delta) % count) + count) % count
}

export function activeTreeNavigation(request: number, current: number) {
  return request === current
}

type DirectorySearchAccess = {
  listDir: (directory: string) => Promise<Array<{ name: string; absolute: string }>>
  searchDir: (directory: string, query: string, limit: number) => Promise<string[]>
  home: () => string
  base: () => string | undefined
}

export function createDirectorySearch(args: DirectorySearchAccess) {
  const cache = new Map<string, Promise<Array<{ name: string; absolute: string }>>>()
  let current = 0

  const scoped = (value: string) => {
    const base = args.base()
    if (!base) return
    const raw = normalizePickerDrive(value)
    if (!raw) return { directory: trimPickerPath(base), path: '' }
    const home = args.home()
    if (raw === '~') return { directory: trimPickerPath(home || base), path: '' }
    if (raw.startsWith('~/')) return { directory: trimPickerPath(home || base), path: raw.slice(2) }
    const root = pickerRoot(raw)
    if (root) return { directory: trimPickerPath(root), path: raw.slice(root.length) }
    return { directory: trimPickerPath(base), path: raw }
  }

  const directories = async (directory: string) => {
    const key = trimPickerPath(directory)
    const existing = cache.get(key)
    if (existing) return existing
    const request = args
      .listDir(key)
      .catch(() => [] as Array<{ name: string; absolute: string }>)
      .then((nodes) =>
        nodes.map((node) => ({
          name: node.name,
          absolute: trimPickerPath(normalizePickerDrive(node.absolute)),
        })),
      )
    cache.set(key, request)
    return request
  }

  const match = async (directory: string, query: string, limit: number) => {
    const items = await directories(directory)
    if (!query) return items.slice(0, limit).map((item) => item.absolute)
    return fuzzysort.go(query, items, { key: 'name', limit }).map((item) => item.obj.absolute)
  }

  return async (filter: string): Promise<string[]> => {
    const token = ++current
    const active = () => token === current
    const value = cleanPickerInput(filter)
    const input = scoped(value)
    if (!input) return []
    const raw = normalizePickerDrive(value)
    const pathInput = raw.startsWith('~') || !!pickerRoot(raw) || raw.includes('/')
    const query = normalizePickerDrive(input.path)
    if (!pathInput) {
      const results = await args
        .searchDir(input.directory, query, 50)
        .then((items) => items ?? [])
        .catch(() => [] as string[])
      if (!active()) return []
      return results.map((path) => joinPickerPath(input.directory, path)).slice(0, 50)
    }
    const segments = query.replace(/^\/+/, '').split('/')
    const head = segments.slice(0, -1).filter((part) => part && part !== '.')
    const tail = segments.at(-1) ?? ''
    let paths = [input.directory]
    for (const part of head) {
      if (!active()) return []
      if (part === '..') {
        paths = paths.map(pickerParent)
        continue
      }
      paths = Array.from(
        new Set((await Promise.all(paths.map((path) => match(path, part, 4)))).flat()),
      ).slice(0, 12)
      if (!active() || paths.length === 0) return []
    }
    const matches = Array.from(
      new Set((await Promise.all(paths.map((path) => match(path, tail, 50)))).flat()),
    )
    if (!active()) return []
    const base = raw.startsWith('~') ? trimPickerPath(input.directory) : ''
    if (raw.endsWith('/') || !tail) {
      return Array.from(new Set([base, ...matches].filter(Boolean))).slice(0, 50)
    }
    const target = matches.find((path) => getFilename(path).toLowerCase() === tail.toLowerCase())
    if (!target) return matches.slice(0, 50)
    const children = await match(target, '', 30)
    if (!active()) return []
    return Array.from(new Set([base, ...matches, ...children].filter(Boolean))).slice(0, 50)
  }
}

export type { DirectorySearchAccess }
