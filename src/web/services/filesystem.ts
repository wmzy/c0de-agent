import { appendQuery, get } from '@/services/api.js'

type DirectoryEntry = {
  name: string
  path: string
}

type BrowseResult = {
  path: string
  directories: DirectoryEntry[]
}

type SearchResult = {
  items: string[]
}

const filesystemAPI = {
  browse: (path: string) =>
    get<BrowseResult>(`/api/filesystem/browse?path=${encodeURIComponent(path)}`),
  home: () => get<{ path: string }>('/api/filesystem/home'),
  search: (directory: string, q: string, limit = 50) =>
    get<SearchResult>(
      appendQuery('/api/filesystem/search', {
        directory,
        q,
        limit: String(limit),
      }),
    ),
}

export type { BrowseResult, DirectoryEntry, SearchResult }
export { filesystemAPI }

export function filesSearchKey(query: string, projectId?: string) {
  return ['files', 'search', query, projectId ?? ''] as const
}
