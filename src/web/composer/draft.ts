import { type ContentPart, type ImagePart, isPromptEmpty, type Prompt } from '@/composer/types.js'
import { parseStoredJson, storageGet, storageRemove, storageSet } from '@/utils/storage.js'

const DRAFT_KEY_PREFIX = 'composer-draft.v1:'
const MAX_DRAFT_IMAGE_CHARS = 512 * 1024

type StoredDraft = { prompt: Prompt; images: ImagePart[] }

function draftStorageKey(scope: string): string {
  return `${DRAFT_KEY_PREFIX}${scope}`
}

function isStoredPart(value: unknown): value is ContentPart {
  if (!value || typeof value !== 'object') return false
  const part = value as Record<string, unknown>
  if (typeof part.start !== 'number' || typeof part.end !== 'number') return false
  switch (part.type) {
    case 'text':
      return typeof part.content === 'string'
    case 'file':
      return typeof part.path === 'string' && typeof part.content === 'string'
    case 'snippet':
      return (
        typeof part.path === 'string' &&
        typeof part.lineStart === 'number' &&
        typeof part.lineEnd === 'number' &&
        typeof part.label === 'string' &&
        typeof part.snippet === 'string'
      )
    case 'terminal':
      return typeof part.label === 'string' && typeof part.content === 'string'
    default:
      return false
  }
}

function isStoredImage(value: unknown): value is ImagePart {
  if (!value || typeof value !== 'object') return false
  const image = value as Record<string, unknown>
  return (
    image.type === 'image' && typeof image.mediaType === 'string' && typeof image.data === 'string'
  )
}

function loadDraft(scope: string): StoredDraft | null {
  const raw = storageGet(draftStorageKey(scope))
  const parsed = parseStoredJson<{ prompt?: unknown; images?: unknown }>(raw)
  if (!parsed) return null
  if (!Array.isArray(parsed.prompt) || !parsed.prompt.every(isStoredPart)) return null
  const images = Array.isArray(parsed.images) ? parsed.images.filter(isStoredImage) : []
  return { prompt: parsed.prompt, images }
}

function saveDraft(scope: string, prompt: Prompt, images: ImagePart[]): void {
  if (isPromptEmpty(prompt) && images.length === 0) {
    storageRemove(draftStorageKey(scope))
    return
  }
  const key = draftStorageKey(scope)
  const imageChars = images.reduce((n, i) => n + i.data.length, 0)
  const payload: StoredDraft =
    imageChars > MAX_DRAFT_IMAGE_CHARS ? { prompt, images: [] } : { prompt, images }
  storageSet(key, JSON.stringify(payload))
}

function clearSessionDraft(sessionId: string): void {
  storageRemove(draftStorageKey(`s:${sessionId}`))
}

export type { StoredDraft }
export {
  clearSessionDraft,
  DRAFT_KEY_PREFIX,
  draftStorageKey,
  loadDraft,
  MAX_DRAFT_IMAGE_CHARS,
  saveDraft,
}
