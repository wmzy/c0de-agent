import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ModelSelection } from '@/components/ModelSelector.js'
import { useConfig } from '@/contexts/ConfigContext.js'
import { providersQueryOptions } from '@/services/provider.js'
import { parseStoredJson, storageGet, storageRemove, storageSet } from '@/utils/storage.js'

const SELECTION_KEY = 'c0de-agent:modelSelection'
const AGENT_KEY = 'c0de-agent:selectedAgent'
const TOOLS_KEY = 'c0de-agent:enabledTools'

function selectionKey(projectId?: string): string {
  return projectId ? `${SELECTION_KEY}:${projectId}` : SELECTION_KEY
}

function agentKey(projectId?: string): string {
  return projectId ? `${AGENT_KEY}:${projectId}` : AGENT_KEY
}

function toolsKey(projectId?: string): string {
  return projectId ? `${TOOLS_KEY}:${projectId}` : TOOLS_KEY
}

function readSelection(projectId?: string): ModelSelection {
  const saved = storageGet(selectionKey(projectId))
  const fallback = saved ?? storageGet(SELECTION_KEY)
  if (fallback) {
    const parsed = parseStoredJson<ModelSelection>(fallback)
    if (parsed) return parsed
  }
  return { provider: '', model: '' }
}

function readTools(projectId?: string): Set<string> | null {
  const raw = storageGet(toolsKey(projectId))
  const parsed = parseStoredJson<unknown>(raw)
  if (!parsed || !Array.isArray(parsed) || !parsed.every((t) => typeof t === 'string')) return null
  return new Set(parsed)
}

function readAgent(projectId?: string): string {
  return storageGet(agentKey(projectId)) ?? storageGet(AGENT_KEY) ?? 'default'
}

export function useComposerDefaults(projectId?: string) {
  const { config } = useConfig(projectId)
  const { data: providersData } = useQuery({
    ...providersQueryOptions(projectId),
    staleTime: 60_000,
  })

  const providers = providersData?.providers ?? []
  const [selection, setSelection] = useState<ModelSelection>(() => readSelection(projectId))
  const selectionTouchedRef = useRef(false)
  const setAndPersistSelection = useCallback(
    (v: ModelSelection) => {
      selectionTouchedRef.current = true
      storageSet(selectionKey(projectId), JSON.stringify(v))
      setSelection(v)
    },
    [projectId],
  )

  const applyCorrectedSelection = useCallback(
    (v: ModelSelection) => {
      storageSet(selectionKey(projectId), JSON.stringify(v))
      setSelection(v)
    },
    [projectId],
  )
  const [enabledTools, setEnabledToolsState] = useState<Set<string> | null>(() =>
    readTools(projectId),
  )
  const setEnabledTools = useCallback(
    (v: Set<string> | null) => {
      setEnabledToolsState(v)
      if (v === null) storageRemove(toolsKey(projectId))
      else storageSet(toolsKey(projectId), JSON.stringify(Array.from(v)))
    },
    [projectId],
  )
  const [agentName, setAgentNameState] = useState<string>(() => readAgent(projectId))
  const setAgentName = (name: string) => {
    storageSet(agentKey(projectId), name)
    setAgentNameState(name)
  }

  useEffect(() => {
    selectionTouchedRef.current = false
    setSelection(readSelection(projectId))
    setEnabledToolsState(readTools(projectId))
    setAgentNameState(readAgent(projectId))
  }, [projectId])

  useEffect(() => {
    if (!providersData || selectionTouchedRef.current) return
    const def = providersData.defaultProvider
    const provider =
      selection.provider && providers.some((p) => p.name === selection.provider)
        ? selection.provider
        : providers.some((p) => p.name === def)
          ? def
          : (providers[0]?.name ?? '')
    const provDef = config?.providers?.find((p) => p.name === provider)
    const declared = provDef?.models ? Object.keys(provDef.models) : undefined
    const preferred = selection.model || config?.defaultModel || ''
    let model = preferred
    if (declared && declared.length > 0 && !declared.includes(preferred)) {
      model = declared[0] ?? ''
    }
    if (provider !== selection.provider || model !== selection.model) {
      applyCorrectedSelection({ provider, model })
    }
  }, [
    providers,
    providersData,
    config,
    selection.provider,
    selection.model,
    applyCorrectedSelection,
  ])

  return {
    selection,
    setSelection: setAndPersistSelection,
    enabledTools,
    setEnabledTools,
    agentName,
    setAgentName,
    providers,
    providersData,
  }
}
