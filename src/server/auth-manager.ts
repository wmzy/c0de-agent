import { randomBytes } from 'node:crypto'
import { existsSync, type FSWatcher, mkdirSync, statSync, watch, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { timingSafeEqualString } from '../shared/utils/constant-time.js'
import { sha256Hex } from '../shared/utils/hash.js'
import { readJsonFileSafe, writeJsonFileSafe } from '../shared/utils/json-file.js'
import { readTokenFile } from './token-file.js'

const DEVICES_FILENAME = 'devices.json'

const DEFAULT_FIRST_DEVICE_TTL_MS = 5 * 60 * 1000

type DeviceRecord = {
  id: string
  name: string
  tokenHash: string
  createdAt: number
}

type PendingPairing = {
  pairingId: string
  deviceName: string
  code: string
  createdAt: number
  status: 'pending' | 'approved' | 'denied'
  source: string
  deviceToken?: string
}

type DevicesFile = {
  version: 1
  devices: DeviceRecord[]
}

type AuthManagerOptions = {
  dataDir: string
  staticToken?: string
  tokenFilePath?: string
  pairingTtlMs?: number
  firstDeviceTtlMs?: number
  now?: () => number
}

type FirstDeviceRegistration =
  | { ok: true; deviceToken: string }
  | { ok: false; reason: 'static_mode' | 'invalid_bootstrap' | 'devices_exist' | 'ttl_expired' }

export type AuthManager = {
  readonly bootstrap: string | undefined
  verify(token: string | undefined): boolean
  verifyHandoff(token: string | undefined): boolean
  registerFirstDevice(bootstrapToken: string, deviceName: string): Promise<FirstDeviceRegistration>
  requestPairing(deviceName: string, source?: string): { pairingId: string; code: string } | null
  pairingStatus(
    pairingId: string,
  ):
    | { status: 'pending' }
    | { status: 'approved'; deviceToken: string }
    | { status: 'denied' }
    | { status: 'not_found' }
  listPairings(): Array<{
    pairingId: string
    deviceName: string
    code: string
    createdAt: number
    source: string
  }>
  approvePairing(
    pairingId: string,
    code: string,
  ): 'approved' | 'not_found' | 'expired' | 'code_mismatch' | 'already_handled'
  denyPairing(pairingId: string): boolean
  listDevices(): Array<{ id: string; name: string; createdAt: number }>
  revokeDevice(id: string): boolean
  persist(): void
  dispose(): void
}

function hashToken(token: string): string {
  return sha256Hex(token)
}

export function readDevicesFile(path: string): DeviceRecord[] {
  const raw = readJsonFileSafe<DevicesFile>(path)
  const devices: DeviceRecord[] = []
  for (const d of raw?.devices ?? []) {
    if (d && typeof d.id === 'string' && typeof d.tokenHash === 'string') {
      devices.push(d)
    }
  }
  return devices
}

export function writeDevicesFile(path: string, devices: DeviceRecord[]): void {
  writeJsonFileSafe(path, { version: 1, devices } satisfies DevicesFile, { pretty: true })
}

export function createAuthManager(opts: AuthManagerOptions): AuthManager {
  const { dataDir, staticToken, tokenFilePath, now = Date.now } = opts
  const pairingTtlMs = opts.pairingTtlMs ?? 10 * 60 * 1000
  const firstDeviceTtlMs = opts.firstDeviceTtlMs ?? DEFAULT_FIRST_DEVICE_TTL_MS
  const tokenPath = tokenFilePath ?? join(dataDir, 'auth-token')
  const devicesPath = join(dataDir, DEVICES_FILENAME)

  let bootstrap: string | undefined =
    staticToken && staticToken.length > 0 ? staticToken : readTokenFile(tokenPath)

  const devices = new Map<string, DeviceRecord>()
  loadDevices()

  const pending = new Map<string, PendingPairing>()

  function loadDevices(): void {
    devices.clear()
    for (const d of readDevicesFile(devicesPath)) devices.set(d.id, d)
  }

  let watcher: FSWatcher | undefined
  try {
    watcher = watch(dirname(devicesPath), (_event, filename) => {
      if (filename === basename(devicesPath)) loadDevices()
    })
    watcher.unref()
  } catch {}

  function persist(): void {
    try {
      writeDevicesFile(devicesPath, Array.from(devices.values()))
    } catch {}
  }

  function rotateBootstrap(): void {
    if (staticToken && staticToken.length > 0) return
    bootstrap = randomBytes(32).toString('hex')
    try {
      if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true })
      writeFileSync(tokenPath, bootstrap, 'utf-8')
    } catch {}
  }

  function verifyDeviceToken(token: string): boolean {
    const h = hashToken(token)
    for (const d of devices.values()) {
      if (timingSafeEqualString(d.tokenHash, h)) return true
    }
    return false
  }

  function verifyBootstrap(token: string | undefined): boolean {
    if (!token || !bootstrap) return false
    return timingSafeEqualString(token, bootstrap)
  }

  function bootstrapAge(): number | null {
    if (staticToken && staticToken.length > 0) return null
    try {
      return now() - statSync(tokenPath).mtimeMs
    } catch {
      return null
    }
  }

  function cleanExpiredPairings(): void {
    const cutoff = now() - pairingTtlMs
    for (const [id, p] of pending) {
      if (p.createdAt <= cutoff) pending.delete(id)
    }
  }

  function livePairing(pairingId: string): PendingPairing | 'expired' | undefined {
    const p = pending.get(pairingId)
    if (!p) return undefined
    if (p.createdAt <= now() - pairingTtlMs) {
      pending.delete(pairingId)
      return 'expired'
    }
    return p
  }

  return {
    get bootstrap() {
      return bootstrap
    },

    verify(token) {
      if (!token) return false
      if (staticToken && staticToken.length > 0) return timingSafeEqualString(token, staticToken)
      return verifyDeviceToken(token)
    },

    verifyHandoff(token) {
      if (!token) return false
      if (verifyDeviceToken(token)) return true
      if (verifyBootstrap(token)) return true
      return false
    },

    async registerFirstDevice(bootstrapToken, deviceName) {
      if (staticToken && staticToken.length > 0) return { ok: false, reason: 'static_mode' }
      if (devices.size > 0) return { ok: false, reason: 'devices_exist' }
      if (!verifyBootstrap(bootstrapToken)) return { ok: false, reason: 'invalid_bootstrap' }
      if (firstDeviceTtlMs > 0) {
        const age = bootstrapAge()
        if (age != null && age > firstDeviceTtlMs) return { ok: false, reason: 'ttl_expired' }
      }

      const deviceToken = randomBytes(32).toString('hex')
      const record: DeviceRecord = {
        id: randomBytes(16).toString('hex'),
        name: deviceName || '设备',
        tokenHash: hashToken(deviceToken),
        createdAt: now(),
      }
      devices.set(record.id, record)
      persist()
      rotateBootstrap()
      return { ok: true, deviceToken }
    },

    requestPairing(deviceName, source) {
      if (staticToken && staticToken.length > 0) return null
      cleanExpiredPairings()
      const pendingCount = Array.from(pending.values()).filter((p) => p.status === 'pending').length
      if (pendingCount >= 10) return null
      const src = source ?? 'unknown'
      const perSource = Array.from(pending.values()).filter(
        (p) => p.status === 'pending' && p.source === src,
      ).length
      if (perSource >= 3) return null
      const pairingId = randomBytes(16).toString('hex')
      const code = String(100000 + Math.floor(Math.random() * 900000))
      pending.set(pairingId, {
        pairingId,
        deviceName: deviceName || '新设备',
        code,
        createdAt: now(),
        status: 'pending',
        source: src,
      })
      return { pairingId, code }
    },

    pairingStatus(pairingId) {
      const p = livePairing(pairingId)
      if (!p || p === 'expired') return { status: 'not_found' }
      if (p.status === 'approved') {
        const deviceToken = p.deviceToken ?? ''
        if (deviceToken) {
          const record: DeviceRecord = {
            id: randomBytes(16).toString('hex'),
            name: p.deviceName,
            tokenHash: hashToken(deviceToken),
            createdAt: now(),
          }
          devices.set(record.id, record)
          persist()
          pending.delete(pairingId)
        }
        return { status: 'approved', deviceToken }
      }
      if (p.status === 'denied') return { status: 'denied' }
      return { status: 'pending' }
    },

    listPairings() {
      cleanExpiredPairings()
      return Array.from(pending.values())
        .filter((p) => p.status === 'pending')
        .map((p) => ({
          pairingId: p.pairingId,
          deviceName: p.deviceName,
          code: p.code,
          createdAt: p.createdAt,
          source: p.source,
        }))
    },

    approvePairing(pairingId, code) {
      const p = livePairing(pairingId)
      if (!p) return 'not_found'
      if (p === 'expired') return 'expired'
      if (p.status !== 'pending') return 'already_handled'
      if (String(code ?? '').trim() !== p.code) return 'code_mismatch'
      const deviceToken = randomBytes(32).toString('hex')
      p.status = 'approved'
      p.deviceToken = deviceToken
      return 'approved'
    },

    denyPairing(pairingId) {
      const p = livePairing(pairingId)
      if (!p || p === 'expired') return false
      if (p.status !== 'pending') return false
      p.status = 'denied'
      return true
    },

    listDevices() {
      return Array.from(devices.values()).map((d) => ({
        id: d.id,
        name: d.name,
        createdAt: d.createdAt,
      }))
    },

    revokeDevice(id) {
      const ok = devices.delete(id)
      if (ok) persist()
      return ok
    },

    dispose() {
      watcher?.close()
      watcher = undefined
    },

    persist,
  }
}

export type { DeviceRecord, PendingPairing }
