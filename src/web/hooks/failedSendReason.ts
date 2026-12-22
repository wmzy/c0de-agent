import type { ComposerSendPayload, ImagePart } from '@/composer/types.js'
import { createSessionMirror } from '@/hooks/sessionMirror.js'

export type FailedSend = {
  reason: string
  payload: Pick<ComposerSendPayload, 'text' | 'prompt' | 'images'> & { files: string[] }
}

const failedSend = createSessionMirror<FailedSend>('c0de-agent:failedSend:')

export const failedSendReason = {
  set: failedSend.set,
  take: failedSend.take,
  delete: failedSend.delete,
}

export type { ImagePart }
