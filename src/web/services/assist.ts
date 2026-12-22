import { get, post } from '@/services/api.js'

const assistAPI = {
  predictPrompt: (sessionId: string) =>
    post<{ prediction: string | null }>(`/api/sessions/${sessionId}/predict-prompt`),
  recap: (sessionId: string) =>
    get<{ recap: string | null; cached: boolean }>(`/api/sessions/${sessionId}/recap`),
}

export { assistAPI }
