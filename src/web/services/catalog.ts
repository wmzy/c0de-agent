import type {
  CatalogModel,
  CatalogProvider,
  ProviderDetailResult,
  SearchResult,
} from '@shared/types/catalog.js'
import { get, post } from '@/services/api.js'

const catalogAPI = {
  listProviders: () => get<{ providers: CatalogProvider[] }>('/api/catalog/providers'),
  getProviderModels: (id: string) =>
    get<ProviderDetailResult>(`/api/catalog/providers/${encodeURIComponent(id)}/models`),
  search: (query: string) =>
    get<SearchResult>(`/api/catalog/search?q=${encodeURIComponent(query)}`),
  refresh: () => post<{ refreshed: boolean }>('/api/catalog/refresh'),
}

export type { CatalogModel, CatalogProvider, ProviderDetailResult, SearchResult }
export { catalogAPI }

export function catalogProvidersKey() {
  return ['catalog', 'providers'] as const
}

export function catalogProviderModelsKey(id: string) {
  return ['catalog', 'providers', id, 'models'] as const
}
