import type { Prompt } from '@/composer/types.js'
import type { ChatOpts } from '@/hooks/chatState.js'
import { createSessionMirror } from '@/hooks/sessionMirror.js'

export type PendingFirstMessage = {
  text: string
  opts: ChatOpts
  prompt?: Prompt
}

const pending = createSessionMirror<PendingFirstMessage>('c0de-agent:pendingFirst:')

export const pendingFirstMessage = {
  set: pending.set,
  get: pending.get,
  delete: pending.delete,
}
