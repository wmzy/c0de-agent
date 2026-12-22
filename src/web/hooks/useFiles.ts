import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { fileAPI } from '@/services/file.js'
import { filesSearchKey } from '@/services/filesystem.js'
import type { FileSearchResult } from '@/types/index.js'

export function useFileSearch(query: string, projectId?: string) {
  return useQuery({
    queryKey: filesSearchKey(query, projectId),
    queryFn: () => fileAPI.search(query, projectId),
    enabled: query.trim().length > 0,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  })
}

export type { FileSearchResult }
