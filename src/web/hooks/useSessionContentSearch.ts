import type { Session } from '@shared/types/message.js'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { useDebouncedValue } from '@/hooks/useDebouncedValue.js'
import { sessionAPI, sessionSearchKey } from '@/services/session.js'
import { messageOf } from '@/utils/errors.js'

export type SessionContentMatch = { session: Session; matchedBy: 'title' | 'content' }

export function useSessionContentSearch(
  projectId: string,
  opts?: { includeDeleted?: boolean },
): {
  search: string
  setSearch: (v: string) => void
  debounced: string
  reset: () => void
  results: SessionContentMatch[] | undefined
  pending: boolean
  error: boolean
  errorMessage: string | null
  refetch: () => void
} {
  const includeDeleted = opts?.includeDeleted ?? false
  const [search, setSearch] = useState('')
  const trimmed = search.trim()
  const [debounced, setDebounced] = useDebouncedValue(trimmed, 300)
  const reset = useCallback(() => {
    setSearch('')
    setDebounced('')
  }, [setDebounced])
  const {
    data,
    isLoading,
    isError,
    error,
    refetch: rqRefetch,
  } = useQuery({
    queryKey: sessionSearchKey(projectId, debounced, includeDeleted),
    queryFn: () =>
      includeDeleted
        ? sessionAPI.search(debounced, projectId, true)
        : sessionAPI.search(debounced, projectId),
    enabled: debounced.length >= 1,
    staleTime: 10_000,
  })
  return {
    search,
    setSearch,
    debounced,
    reset,
    results: data?.results,
    pending: trimmed.length >= 1 && (trimmed !== debounced || isLoading),
    error: isError,
    errorMessage: error ? messageOf(error) : null,
    refetch: () => void rqRefetch(),
  }
}
