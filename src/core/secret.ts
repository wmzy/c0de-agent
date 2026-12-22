import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { hostname, userInfo } from 'node:os'

const PREFIX = 'enc:'
const SALT = 'c0de-agent-apikey-v1'

function machineId(): string {
  try {
    return `${hostname()}:${userInfo().username}`
  } catch {
    return `${hostname()}:${process.env.USER ?? 'anonymous'}`
  }
}

function deriveKey(): Buffer {
  return scryptSync(machineId(), SALT, 32)
}

export function isEncryptedSecret(stored: string): boolean {
  return stored.startsWith(PREFIX)
}

export function encryptSecret(plaintext: string): string {
  const key = deriveKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PREFIX + Buffer.concat([iv, tag, enc]).toString('base64')
}

export function decryptSecret(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored
  const buf = Buffer.from(stored.slice(PREFIX.length), 'base64')
  const iv = buf.subarray(0, 12)
  const tag = buf.subarray(12, 28)
  const enc = buf.subarray(28)
  const key = deriveKey()
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
}

export function decryptSecretSafe(stored: string): string | undefined {
  if (!stored.startsWith(PREFIX)) return stored
  try {
    return decryptSecret(stored)
  } catch {
    return undefined
  }
}
