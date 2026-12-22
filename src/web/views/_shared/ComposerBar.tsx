import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { AgentSelector } from '@/components/AgentSelector.js'
import { type ModelSelection, ModelSelector } from '@/components/ModelSelector.js'
import { ToolToggle } from '@/components/ToolToggle.js'
import { agentsQueryOptions } from '@/services/agent.js'

export function useAgents() {
  return useQuery({
    ...agentsQueryOptions(),
    staleTime: 60_000,
  })
}

export function useComposerBar({
  projectId,
  agentName,
  onAgentNameChange,
  selection,
  onSelectionChange,
  enabledTools,
  onEnabledToolsChange,
  disabled,
}: {
  projectId: string
  agentName: string
  onAgentNameChange: (name: string) => void
  selection: ModelSelection
  onSelectionChange: (v: ModelSelection) => void
  enabledTools: Set<string> | null
  onEnabledToolsChange: (v: Set<string> | null) => void
  disabled: boolean
}): { modelBar: ReactNode; toolToggle: ReactNode } {
  const {
    data: agentsData,
    isError: agentsFailed,
    error: agentsError,
    refetch: refetchAgents,
  } = useAgents()
  return {
    modelBar: (
      <>
        <AgentSelector
          value={agentName}
          onChange={onAgentNameChange}
          agents={agentsData?.agents ?? []}
          error={agentsFailed ? agentsError : null}
          onRetry={() => void refetchAgents()}
        />
        <ModelSelector value={selection} onChange={onSelectionChange} projectId={projectId} />
      </>
    ),
    toolToggle: (
      <ToolToggle
        enabled={enabledTools}
        onChange={onEnabledToolsChange}
        disabled={disabled}
        projectId={projectId}
      />
    ),
  }
}
