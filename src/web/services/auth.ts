import { del, get, post } from '@/services/api.js'

type PairingRequestResult = {
  pairingId: string
  code: string
  hasAuthorizedDevices?: boolean
}

type PairingStatus =
  | { status: 'pending' }
  | { status: 'approved'; deviceToken: string }
  | { status: 'denied' }
  | { status: 'not_found' }

type PendingPairing = {
  pairingId: string
  deviceName: string
  code: string
  createdAt: number
  source: string
}

type AuthorizedDevice = {
  id: string
  name: string
  createdAt: number
}

const authAPI = {
  requestPairing: (deviceName: string) =>
    post<PairingRequestResult>('/api/auth/pairing/request', { deviceName }),
  pairingStatus: (pairingId: string) =>
    get<PairingStatus>(`/api/auth/pairing/status?pairingId=${encodeURIComponent(pairingId)}`),
  listPairings: () => get<{ pairings: PendingPairing[] }>('/api/auth/pairing'),
  approvePairing: (pairingId: string, code: string) =>
    post<{ ok: boolean }>('/api/auth/pairing/approve', { pairingId, code }),
  denyPairing: (pairingId: string) =>
    post<{ ok: boolean }>('/api/auth/pairing/deny', { pairingId }),
  listDevices: () => get<{ devices: AuthorizedDevice[] }>('/api/auth/devices'),
  revokeDevice: (id: string) => del<{ ok: boolean }>(`/api/auth/devices/${encodeURIComponent(id)}`),
}

export function authDevicesKey() {
  return ['auth', 'devices'] as const
}

export type { AuthorizedDevice, PairingRequestResult, PairingStatus, PendingPairing }
export { authAPI }
