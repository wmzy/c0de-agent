import type { Config } from '@shared/types/config.js'
import { useQuery } from '@tanstack/react-query'
import { createContext, useCallback, useContext } from 'react'
import { configAPI } from '@/services/config.js'

type ConfigContextValue = {
  config: Config | null
  loading: boolean
  warnings: string[]
  scopes: { global: Partial<Config> | null; project: Partial<Config> | null }
  refresh: () => Promise<void>
}

const ConfigContext = createContext<ConfigContextValue | null>(null)

export function configQueryOptions(projectId?: string) {
  return {
    queryKey: ['config', 'project', projectId] as const,
    queryFn: () => configAPI.get(projectId),
  }
}

export function configRootKey() {
  return ['config'] as const
}

function toConfigContextValue(
  resp: Awaited<ReturnType<typeof configAPI.get>> | undefined,
  loading: boolean,
  refresh: () => Promise<void>,
): ConfigContextValue {
  return {
    config: resp?.config ?? null,
    loading,
    warnings: resp?.warnings ?? [],
    scopes: resp?.scopes ?? { global: null, project: null },
    refresh,
  }
}

export function ConfigProvider({ children }: { children: React.ReactNode }) {
  const { data: resp, isLoading: loading, refetch } = useQuery(configQueryOptions())

  const refresh = useCallback(async () => {
    await refetch()
  }, [refetch])

  return (
    <ConfigContext.Provider value={toConfigContextValue(resp, loading, refresh)}>
      {children}
    </ConfigContext.Provider>
  )
}

export function useConfig(projectId?: string): ConfigContextValue {
  const serverCtx = useContext(ConfigContext)
  if (!serverCtx) throw new Error('useConfig must be used within ConfigProvider')

  const projectQuery = useQuery({
    ...configQueryOptions(projectId),
    enabled: !!projectId,
  })
  const refresh = useCallback(async () => {
    await projectQuery.refetch()
  }, [projectQuery.refetch])

  if (!projectId) return serverCtx

  return toConfigContextValue(projectQuery.data, projectQuery.isLoading, refresh)
}
