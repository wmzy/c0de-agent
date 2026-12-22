type CatalogProvider = {
  id: string
  name: string
  npm?: string
  api?: string
  env: string[]
  doc?: string
  modelCount: number
}

type CatalogModel = {
  id: string
  name: string
  family?: string
  reasoning: boolean
  toolCall: boolean
  attachment: boolean
  temperature: boolean
  context: number
  output: number
  costInput?: number
  costOutput?: number
}

type ProviderDetailResult = {
  provider: CatalogProvider
  models: CatalogModel[]
}

type SearchResult = {
  providers: CatalogProvider[]
  models: Array<CatalogProvider & { model: CatalogModel }>
}

export type { CatalogModel, CatalogProvider, ProviderDetailResult, SearchResult }
