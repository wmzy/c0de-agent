import { useQuery } from '@tanstack/react-query'
import {
  type CommandInfo,
  commandsAPI,
  commandsRootKey,
  type SubcommandDef,
} from '@/services/commands.js'

export function useCommands() {
  return useQuery({
    queryKey: commandsRootKey(),
    queryFn: () => commandsAPI.list(),
    staleTime: Infinity,
    select: (data) => data.commands,
  })
}

export type { CommandInfo, SubcommandDef }
