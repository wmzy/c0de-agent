import type { ChatOpts } from '@/hooks/chatState.js'
import type { SendPayload } from '@/views/Chat.js'

export function chatSendOptions(
  selection: { provider: string; model: string },
  agentName: string,
  enabledTools: Set<string> | null | undefined,
  payload: SendPayload,
): ChatOpts {
  return {
    provider: selection.provider,
    model: selection.model,
    agent: agentName,
    ...(enabledTools ? { tools: Array.from(enabledTools) } : {}),
    ...(payload.images.length ? { images: payload.images } : {}),
    ...(payload.files.length ? { files: payload.files } : {}),
    ...(payload.agents.length ? { agents: payload.agents } : {}),
  }
}
