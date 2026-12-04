/**
 * Device-scoped custody of the profile data key.
 *
 * The data key is the single encryption identity of a profile: backups, cloud sync payloads and
 * the encrypted database are all sealed with it. Historically it existed only inside a user-created
 * vault, so a user who never set a passphrase had no key (and therefore no backup or sync) at all.
 * This module defines the second key source: a copy of the same 32-byte key wrapped by the
 * operating system keystore (DPAPI / Keychain / libsecret through Electron `safeStorage`).
 *
 * Properties:
 * - the plaintext key never touches the disk; only the keystore ciphertext is persisted;
 * - the file is bound to a key id (SHA-256 fingerprint) so a corrupted or swapped copy is rejected
 *   instead of silently becoming a different encryption identity;
 * - the store is a port, so `VaultService` stays Electron-free and unit-testable with an in-memory
 *   implementation.
 *
 * The store is deliberately optional: a `VaultService` without one behaves exactly as before
 * (vault passphrase only). The main-process composition installs the `safeStorage` implementation
 * at startup (`device-key-runtime.ts`).
 */
import { createHash } from 'node:crypto'
import { VaultError } from './errors.ts'

/** File name of the wrapped device key inside the vault directory. */
export const DEVICE_KEY_FILE_NAME = 'device-key.json'
/** Format marker of the on-disk device key envelope. */
export const DEVICE_KEY_FILE_FORMAT = 'rytenbench.vault-device-key'
/** Version of the device key envelope this build reads and writes. */
export const DEVICE_KEY_FILE_VERSION = 1
/** Upper bound for the envelope file; the real one is a few KiB. */
export const DEVICE_KEY_FILE_MAX_BYTES = 64 * 1024

/** Persisted envelope around the operating-system-encrypted key copy. */
export interface DeviceKeyFile {
  readonly format: typeof DEVICE_KEY_FILE_FORMAT
  readonly version: number
  /** SHA-256 of the plaintext key, hex; public fingerprint, not key material. */
  readonly keyId: string
  /** Opaque keystore ciphertext, base64. Decryption is the store's responsibility. */
  readonly wrapped: string
  readonly createdAt: string
}

/**
 * Persistence port for the device-scoped key copy.
 *
 * Implementations must fail closed: `load` returns `null` (never a guessed key) when the keystore is
 * unavailable, the file is missing/corrupt, or persistence is currently disabled by policy. `save`
 * must not throw for a policy decision; it simply does not persist.
 */
export interface DeviceKeyStore {
  /** True when this machine can protect a key copy with the OS keystore right now. */
  readonly available: boolean
  /** Returns a 32-byte key copy, or `null` when none can be restored. */
  load(): Promise<Buffer | null>
  /** Persists a copy of `key`; the store owns the buffer it receives (it may zero it). */
  save(key: Buffer): Promise<void>
  /** Removes the persisted copy; missing files are not an error. */
  clear(): Promise<void>
}

/** Structural check used by composition code and tests. */
export function isDeviceKeyStore(value: unknown): value is DeviceKeyStore {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<DeviceKeyStore>
  return (
    typeof candidate.available === 'boolean' &&
    typeof candidate.load === 'function' &&
    typeof candidate.save === 'function' &&
    typeof candidate.clear === 'function'
  )
}

/** Public fingerprint of a data key: SHA-256, lowercase hex. Never reversible. */
export function keyIdOf(key: Uint8Array): string {
  if (!(key instanceof Uint8Array) || key.length === 0) {
    throw new VaultError('invalid-argument', 'A key is required to compute its id')
  }
  return createHash('sha256').update(key).digest('hex')
}

const KEY_ID_RE = /^[0-9a-f]{64}$/
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parses and strictly validates a device key envelope.
 *
 * Only metadata is validated here (the store decrypts `wrapped`); the caller compares the envelope
 * `keyId` with the key it restored so a swapped file cannot silently install another identity.
 */
export function parseDeviceKeyFile(input: string): DeviceKeyFile {
  if (typeof input !== 'string' || input.length === 0) {
    throw new VaultError('invalid-vault', 'The device key file is empty')
  }
  if (Buffer.byteLength(input, 'utf8') > DEVICE_KEY_FILE_MAX_BYTES) {
    throw new VaultError('invalid-vault', 'The device key file is larger than the supported limit')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    throw new VaultError('invalid-vault', 'The device key file is not valid JSON')
  }
  if (!isRecord(parsed)) {
    throw new VaultError('invalid-vault', 'The device key file must be an object')
  }
  if (parsed['format'] !== DEVICE_KEY_FILE_FORMAT) {
    throw new VaultError('invalid-vault', 'The device key file has an unknown format')
  }
  if (parsed['version'] !== DEVICE_KEY_FILE_VERSION) {
    throw new VaultError(
      'unsupported-version',
      `Unsupported device key file version: ${String(parsed['version'])}`
    )
  }
  const keyId = parsed['keyId']
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId)) {
    throw new VaultError('invalid-vault', 'The device key file has an invalid key id')
  }
  const wrapped = parsed['wrapped']
  if (typeof wrapped !== 'string' || wrapped.length === 0) {
    throw new VaultError('invalid-vault', 'The device key file has no wrapped key')
  }
  const createdAt = parsed['createdAt']
  if (typeof createdAt !== 'string' || !ISO_TIMESTAMP_RE.test(createdAt)) {
    throw new VaultError('invalid-vault', 'The device key file has an invalid timestamp')
  }
  return {
    format: DEVICE_KEY_FILE_FORMAT,
    version: DEVICE_KEY_FILE_VERSION,
    keyId,
    wrapped,
    createdAt
  }
}

/** Serialises the envelope after validating it round-trips through the reader. */
export function serializeDeviceKeyFile(input: {
  readonly keyId: string
  readonly wrapped: string
  readonly createdAt: string
}): string {
  const file: DeviceKeyFile = {
    format: DEVICE_KEY_FILE_FORMAT,
    version: DEVICE_KEY_FILE_VERSION,
    keyId: input.keyId,
    wrapped: input.wrapped,
    createdAt: input.createdAt
  }
  const text = JSON.stringify(file)
  parseDeviceKeyFile(text)
  return text
}
