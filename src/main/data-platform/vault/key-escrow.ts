/**
 * Account-side vault key escrow (version 1).
 *
 * The local vault is normally unlockable only on the machine that created it: every key slot in
 * `vault.json` is bound to a factor that never leaves the device. That makes "sign in on a second
 * computer and restore everything" impossible, because the second machine cannot derive the master
 * key that decrypts the account's synced payloads.
 *
 * This module defines the record that closes that gap: the vault master key (MK) wrapped under a
 * key derived from the **account password**, stored as one opaque blob on the account server
 * (`PUT/GET /v1/data/key-record`). The server never sees the MK or the password; the record is
 * already ciphertext, so the sync transport does not need a second encryption pass.
 *
 * ```
 * KEK = scrypt(UTF-8(accountPassword), record.kdf.salt (16 B), N = 2^15, r = 8, p = 1, 32 B)
 * wrap = AES-256-GCM(MK, KEK, random 96-bit nonce, AAD = "rytenbench.vault-escrow|1")
 * ```
 *
 * The scrypt cost is deliberately lighter than the local passphrase slot (N = 2^17, ~300 ms): the
 * escrow record is also opened during sign-in on another machine, where the account password has
 * just been typed and an extra ~70 ms is acceptable, while a server that hands out records to a
 * signed-in account cannot force an unbounded KDF allocation: version 1 only accepts its own
 * parameter set.
 *
 * Record shape (stored as compact JSON, at most `ESCROW_RECORD_MAX_BYTES`):
 *
 * ```json
 * {
 *   "format": "rytenbench.vault-escrow",
 *   "version": 1,
 *   "kdf": {
 *     "name": "scrypt",
 *     "salt": "<canonical base64, 16 bytes>",
 *     "params": { "n": 32768, "r": 8, "p": 1, "keyLength": 32 }
 *   },
 *   "wrap": {
 *     "algorithm": "aes-256-gcm",
 *     "nonce": "<canonical base64, 12 bytes>",
 *     "ciphertext": "<canonical base64, 48 bytes = 32-byte MK + 16-byte GCM tag>"
 *   },
 *   "createdAt": "2026-12-03T00:00:00.000Z"
 * }
 * ```
 *
 * The AAD binds the format name and the record version, like the vault session envelope binds its
 * version: a record cannot be relabelled as a different version, and a wrap from another format
 * cannot be moved into an escrow record.
 *
 * Failure semantics: a malformed record (bad JSON, unknown version, missing field, wrong base64,
 * unexpected KDF parameters) is a typed `VaultError` (`invalid-vault` / `unsupported-version` /
 * `invalid-base64`). A well-formed record that does not authenticate — a wrong account password or
 * a tampered ciphertext — is always the generic `invalid-factor`, with no key material in the
 * error message and no partial MK returned.
 *
 * This module is Electron-free and pure Node so it can be unit-tested with a temporary directory
 * or no storage at all; the caller owns persistence (the account server) and must never log the
 * record content.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt as scryptCallback
} from 'node:crypto'
import { MASTER_KEY_BYTES, decodeBase64, encodeBase64 } from './encoding.ts'
import { keyIdOf } from './device-key.ts'
import { VaultError } from './errors.ts'

/** Format marker of an escrow record; versioned independently of the local vault file. */
export const ESCROW_FORMAT = 'rytenbench.vault-escrow'
/**
 * Version of the escrow record this build writes.
 *
 * Version 2 adds the public `keyId` (SHA-256 fingerprint of the wrapped master key) so a device can
 * detect that its local data key differs from the account's before it starts syncing. Version 1
 * records remain readable; their AAD is bound to version 1, so the reader keeps using the version
 * recorded in the file.
 */
export const ESCROW_FORMAT_VERSION = 2
/** Oldest record version this build still opens (a v1 record has no key id). */
export const ESCROW_MIN_SUPPORTED_VERSION = 1
/** Server-side size cap of one account key record (bytes); the real record is ~400 bytes. */
export const ESCROW_RECORD_MAX_BYTES = 4096

/** Documented version-1 scrypt parameters (lighter than the local passphrase slot: it runs at sign-in). */
export const ESCROW_SCRYPT_N = 32_768
export const ESCROW_SCRYPT_R = 8
export const ESCROW_SCRYPT_P = 1

const SALT_BYTES = 16
const WRAP_ALGORITHM = 'aes-256-gcm'
const WRAP_NONCE_BYTES = 12
const WRAP_TAG_BYTES = 16
/** scrypt needs exactly `128 * N * r` bytes; leave a 2x margin like the passphrase provider. */
const SCRYPT_MAX_MEMORY = 128 * ESCROW_SCRYPT_N * ESCROW_SCRYPT_R * 2
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const AAD_PREFIX = 'rytenbench.vault-escrow'
const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** KDF parameters stored beside the wrapped master key. */
export interface EscrowKdfParameters {
  readonly name: 'scrypt'
  /** Canonical base64, 16 bytes. */
  readonly salt: string
  readonly params: {
    readonly n: number
    readonly r: number
    readonly p: number
    readonly keyLength: number
  }
}

/** Wrapped master key (AES-256-GCM; ciphertext carries the 16-byte tag). */
export interface EscrowWrap {
  readonly algorithm: 'aes-256-gcm'
  readonly nonce: string
  readonly ciphertext: string
}

/** Parsed escrow record. Version 1 has no `keyId`; version 2 requires it. */
export interface VaultEscrowRecord {
  readonly format: typeof ESCROW_FORMAT
  readonly version: number
  /** Public fingerprint of the wrapped key; present from record version 2 on. */
  readonly keyId?: string
  readonly kdf: EscrowKdfParameters
  readonly wrap: EscrowWrap
  readonly createdAt: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new VaultError(
      'invalid-vault',
      `Invalid vault escrow record at ${field}: expected an object`
    )
  }
  return value
}

function fail(field: string, reason: string): never {
  throw new VaultError('invalid-vault', `Invalid vault escrow record at ${field}: ${reason}`)
}

function assertKnownFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string
): void {
  for (const key of Object.keys(record)) {
    if (UNSAFE_JSON_KEYS.has(key)) fail(field, `unsafe field name "${key}"`)
    if (!allowed.includes(key)) fail(field, `unknown field "${key}"`)
  }
}

function requireString(record: Record<string, unknown>, key: string, field: string): string {
  const value = record[key]
  if (typeof value !== 'string') fail(`${field}.${key}`, 'must be a string')
  return value
}

function requireInteger(
  record: Record<string, unknown>,
  key: string,
  field: string,
  expected: number
): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    fail(`${field}.${key}`, 'must be an integer')
  }
  if (value !== expected) {
    // Pinning the cost is what keeps a hostile account server from forcing an unbounded allocation
    // (a record edited to N = 2^30 would otherwise freeze the main process at sign-in).
    fail(
      `${field}.${key}`,
      `must be ${expected} for escrow format version ${ESCROW_FORMAT_VERSION}`
    )
  }
  return value
}

function parseKdf(value: unknown): EscrowKdfParameters {
  const record = asRecord(value, 'kdf')
  assertKnownFields(record, ['name', 'salt', 'params'], 'kdf')
  const name = requireString(record, 'name', 'kdf')
  if (name !== 'scrypt') fail('kdf.name', `must be "scrypt"`)
  const salt = decodeBase64(record['salt'], 'kdf.salt')
  if (salt.length !== SALT_BYTES) fail('kdf.salt', `must be ${SALT_BYTES} bytes`)
  const params = asRecord(record['params'], 'kdf.params')
  assertKnownFields(params, ['n', 'r', 'p', 'keyLength'], 'kdf.params')
  requireInteger(params, 'n', 'kdf.params', ESCROW_SCRYPT_N)
  requireInteger(params, 'r', 'kdf.params', ESCROW_SCRYPT_R)
  requireInteger(params, 'p', 'kdf.params', ESCROW_SCRYPT_P)
  requireInteger(params, 'keyLength', 'kdf.params', MASTER_KEY_BYTES)
  return {
    name: 'scrypt',
    salt: record['salt'] as string,
    params: {
      n: ESCROW_SCRYPT_N,
      r: ESCROW_SCRYPT_R,
      p: ESCROW_SCRYPT_P,
      keyLength: MASTER_KEY_BYTES
    }
  }
}

function parseWrap(value: unknown): EscrowWrap {
  const record = asRecord(value, 'wrap')
  assertKnownFields(record, ['algorithm', 'nonce', 'ciphertext'], 'wrap')
  const algorithm = requireString(record, 'algorithm', 'wrap')
  if (algorithm !== WRAP_ALGORITHM) fail('wrap.algorithm', `must be "${WRAP_ALGORITHM}"`)
  const nonce = decodeBase64(record['nonce'], 'wrap.nonce')
  if (nonce.length !== WRAP_NONCE_BYTES) fail('wrap.nonce', `must be ${WRAP_NONCE_BYTES} bytes`)
  const ciphertext = decodeBase64(record['ciphertext'], 'wrap.ciphertext')
  if (ciphertext.length !== MASTER_KEY_BYTES + WRAP_TAG_BYTES) {
    fail('wrap.ciphertext', `must be ${MASTER_KEY_BYTES + WRAP_TAG_BYTES} bytes`)
  }
  return {
    algorithm: WRAP_ALGORITHM,
    nonce: record['nonce'] as string,
    ciphertext: record['ciphertext'] as string
  }
}

/**
 * Parses and strictly validates an escrow record (JSON text or an already-parsed value).
 *
 * Every structural problem becomes a typed `VaultError`; an unsupported record version is
 * `unsupported-version`, so a record written by a newer build is reported as "upgrade required"
 * instead of "wrong password".
 */
export function parseEscrowRecord(input: string | unknown): VaultEscrowRecord {
  let value: unknown = input
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > ESCROW_RECORD_MAX_BYTES) {
      throw new VaultError(
        'invalid-vault',
        `Invalid vault escrow record: larger than ${ESCROW_RECORD_MAX_BYTES} bytes`
      )
    }
    try {
      value = JSON.parse(input)
    } catch {
      throw new VaultError(
        'invalid-vault',
        'Invalid vault escrow record: the record is not valid JSON'
      )
    }
  }
  const record = asRecord(value, '<root>')
  const format = requireString(record, 'format', '<root>')
  if (format !== ESCROW_FORMAT) fail('format', `must be "${ESCROW_FORMAT}"`)
  const version = record['version']
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    fail('version', 'must be an integer')
  }
  if (
    version !== ESCROW_MIN_SUPPORTED_VERSION &&
    version !== ESCROW_FORMAT_VERSION
  ) {
    throw new VaultError(
      'unsupported-version',
      `Unsupported vault escrow format version ${version}; this build supports versions ${ESCROW_MIN_SUPPORTED_VERSION} and ${ESCROW_FORMAT_VERSION}`
    )
  }
  const createdAt = requireString(record, 'createdAt', '<root>')
  if (!ISO_TIMESTAMP_RE.test(createdAt) || Number.isNaN(Date.parse(createdAt))) {
    fail('createdAt', 'must be an ISO-8601 UTC timestamp')
  }
  const keyId = record['keyId']
  if (version >= 2) {
    if (typeof keyId !== 'string' || !/^[0-9a-f]{64}$/.test(keyId)) {
      fail('keyId', 'must be a lowercase SHA-256 hex fingerprint')
    }
  } else if (keyId !== undefined) {
    fail('keyId', 'is not part of record version 1')
  }
  assertKnownFields(
    record,
    version >= 2
      ? ['format', 'version', 'keyId', 'kdf', 'wrap', 'createdAt']
      : ['format', 'version', 'kdf', 'wrap', 'createdAt'],
    '<root>'
  )
  return {
    format: ESCROW_FORMAT,
    version,
    ...(typeof keyId === 'string' ? { keyId } : {}),
    kdf: parseKdf(record['kdf']),
    wrap: parseWrap(record['wrap']),
    createdAt
  }
}

/** AAD binds the format name and the record's own version (v1 and v2 records stay readable). */
function recordAad(version: number): Buffer {
  return Buffer.from(`${AAD_PREFIX}|${version}`, 'utf8')
}

function assertMasterKey(value: Buffer): void {
  if (!Buffer.isBuffer(value) || value.length !== MASTER_KEY_BYTES) {
    throw new VaultError('invalid-argument', `Master key must be ${MASTER_KEY_BYTES} bytes`)
  }
}

function assertPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length === 0) {
    throw new VaultError('invalid-argument', 'A non-empty account password is required')
  }
}

/** Derives the 32-byte KEK from the account password. Callers must zero the result. */
function deriveKek(accountPassword: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      accountPassword.normalize('NFKC'),
      salt,
      MASTER_KEY_BYTES,
      {
        N: ESCROW_SCRYPT_N,
        r: ESCROW_SCRYPT_R,
        p: ESCROW_SCRYPT_P,
        maxmem: SCRYPT_MAX_MEMORY
      },
      (error, derived) => {
        if (error) reject(error)
        else resolve(derived)
      }
    )
  })
}

export interface CreateEscrowRecordOptions {
  /** Clock used for `createdAt`; injectable for deterministic tests. */
  readonly now?: () => number
}

/**
 * Wraps `masterKey` under the account password and returns the serialised escrow record.
 *
 * The master key buffer is only read; the caller keeps ownership and should zero it when the
 * unlocked vault no longer needs the exported copy. The derived KEK is zeroed here.
 */
export async function createEscrowRecord(
  masterKey: Buffer,
  accountPassword: string,
  options: CreateEscrowRecordOptions = {}
): Promise<string> {
  assertMasterKey(masterKey)
  assertPassword(accountPassword)
  const now = options.now ?? Date.now
  const salt = randomBytes(SALT_BYTES)
  const kek = await deriveKek(accountPassword, salt)
  try {
    const nonce = randomBytes(WRAP_NONCE_BYTES)
    const cipher = createCipheriv(WRAP_ALGORITHM, kek, nonce)
    cipher.setAAD(recordAad(ESCROW_FORMAT_VERSION))
    const body = Buffer.concat([cipher.update(masterKey), cipher.final(), cipher.getAuthTag()])
    const record: VaultEscrowRecord = {
      format: ESCROW_FORMAT,
      version: ESCROW_FORMAT_VERSION,
      keyId: keyIdOf(masterKey),
      kdf: {
        name: 'scrypt',
        salt: encodeBase64(salt),
        params: {
          n: ESCROW_SCRYPT_N,
          r: ESCROW_SCRYPT_R,
          p: ESCROW_SCRYPT_P,
          keyLength: MASTER_KEY_BYTES
        }
      },
      wrap: {
        algorithm: WRAP_ALGORITHM,
        nonce: encodeBase64(nonce),
        ciphertext: encodeBase64(body)
      },
      createdAt: new Date(now()).toISOString()
    }
    const text = JSON.stringify(record)
    // Round-trip through the reader before returning: a writer bug must not upload a record no
    // build can open. (Parsing does not need — and cannot check — the password.)
    parseEscrowRecord(text)
    return text
  } finally {
    kek.fill(0)
  }
}

/**
 * Opens an escrow record with an account password and returns the **raw 32-byte master key**.
 *
 * The caller owns the returned buffer and must zero it once the local vault (or any other
 * consumer) no longer needs it; it is never logged, persisted or exposed through IPC as-is.
 *
 * A wrong password and a tampered ciphertext are indistinguishable (`invalid-factor`); only
 * structural problems reach the caller as a different typed error.
 */
export async function openEscrowRecord(record: string, accountPassword: string): Promise<Buffer> {
  if (typeof record !== 'string' || record.length === 0) {
    throw new VaultError('invalid-argument', 'A vault escrow record is required')
  }
  assertPassword(accountPassword)
  const parsed = parseEscrowRecord(record)
  const salt = decodeBase64(parsed.kdf.salt, 'kdf.salt')
  const nonce = decodeBase64(parsed.wrap.nonce, 'wrap.nonce')
  const body = decodeBase64(parsed.wrap.ciphertext, 'wrap.ciphertext')
  const kek = await deriveKek(accountPassword, salt)
  try {
    const ciphertext = body.subarray(0, MASTER_KEY_BYTES)
    const tag = body.subarray(MASTER_KEY_BYTES)
    try {
      const decipher = createDecipheriv(WRAP_ALGORITHM, kek, nonce)
      decipher.setAAD(recordAad(parsed.version))
      decipher.setAuthTag(tag)
      const masterKey = Buffer.concat([decipher.update(ciphertext), decipher.final()])
      if (masterKey.length !== MASTER_KEY_BYTES) {
        masterKey.fill(0)
        throw new VaultError('invalid-vault', 'Invalid vault escrow record: bad master key length')
      }
      return masterKey
    } catch (error) {
      if (error instanceof VaultError) throw error
      // Never include the ciphertext, the password or the decrypted prefix in the message.
      throw new VaultError(
        'invalid-factor',
        'The account password does not match the vault escrow record'
      )
    }
  } finally {
    kek.fill(0)
  }
}
