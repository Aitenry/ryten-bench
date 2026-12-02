/**
 * The `vault.json` format (version 1) and the AES-256-GCM key wrapping used by every key slot.
 *
 * A vault file stores only public metadata plus the master key wrapped in one or more slots:
 *
 * ```json
 * {
 *   "format": "rytenbench.vault",
 *   "version": 1,
 *   "createdAt": "2026-12-02T12:00:00.000Z",
 *   "slots": [
 *     { "id": "<uuid>", "kind": "passphrase",
 *       "kdf": { "name": "scrypt", "salt": "<base64>", "n": 131072, "r": 8, "p": 1, "keyLength": 32 },
 *       "wrap": { "algorithm": "aes-256-gcm", "nonce": "<base64>", "ciphertext": "<base64>" } },
 *     { "id": "<uuid>", "kind": "recovery-code",
 *       "kdf": { "name": "hkdf-sha256", "salt": "<base64>", "info": "rytenbench/vault/v1/recovery", "keyLength": 32 },
 *       "wrap": { "algorithm": "aes-256-gcm", "nonce": "<base64>", "ciphertext": "<base64>" } },
 *     { "id": "<uuid>", "kind": "webauthn-prf", "credentialId": "<base64url>",
 *       "kdf": { "name": "hkdf-sha256", "salt": "<base64>", "info": "rytenbench/vault/v1/prf", "keyLength": 32 },
 *       "wrap": { "algorithm": "aes-256-gcm", "nonce": "<base64>", "ciphertext": "<base64>" } }
 *   ]
 * }
 * ```
 *
 * Design rules:
 * - every slot is self-describing (KDF parameters are stored beside its wrapped key), so a new
 *   unlock factor is a new `kind` and does not change the file format;
 * - the master key is 32 bytes and its wrapped ciphertext is exactly 48 bytes (32 + 16-byte GCM
 *   tag), which is validated on read;
 * - the wrap is bound to `kind` and slot `id` through AAD, so a slot cannot be moved or renamed;
 * - unknown slot kinds are preserved and stay loadable as long as their generic structure is valid,
 *   so a vault written by a newer build (or a build with a factor this one does not know) is not
 *   invalidated. Extension fields such as the `webauthn-prf` slot's `credentialId` are preserved
 *   verbatim;
 * - parsing is strict: unknown versions are rejected, the two required slots must exist, base64
 *   must be canonical, and KDF parameters must be within safe bounds (a vault.json edited to
 *   request a 4 GiB scrypt allocation is rejected instead of freezing the main process).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { MASTER_KEY_BYTES, decodeBase64, encodeBase64 } from './encoding.ts'
import { VaultError } from './errors.ts'

export const VAULT_FORMAT = 'rytenbench.vault'
export const VAULT_FORMAT_VERSION = 1

const WRAP_ALGORITHM = 'aes-256-gcm'
const WRAP_NONCE_BYTES = 12
const WRAP_TAG_BYTES = 16
const WRAP_AAD_PREFIX = 'rytenbench/vault/v1/wrap'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SLOT_KIND_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const SALT_MIN_BYTES = 8
const SALT_MAX_BYTES = 64
const SCRYPT_MAX_MEMORY_BYTES = 512 * 1024 * 1024
const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Slot kind of the WebAuthn PRF unlock factor. Its credential id is stored as an extension field so
 * the generic slot shape (id/kind/kdf/wrap) stays the same as for every other factor.
 */
export const PRF_SLOT_KIND = 'webauthn-prf'
/** WebAuthn caps the credential id at 1023 bytes; the base64url form is therefore at most 1364 characters. */
const CREDENTIAL_ID_MAX_LENGTH = 1364

/** KDF parameters of a passphrase slot (scrypt, per-vault random salt). */
export interface ScryptKdfParameters {
  readonly name: 'scrypt'
  readonly salt: string
  readonly n: number
  readonly r: number
  readonly p: number
  readonly keyLength: number
}

/** KDF parameters of a recovery-code slot; the code itself is high-entropy, so HKDF is enough. */
export interface HkdfKdfParameters {
  readonly name: 'hkdf-sha256'
  readonly salt: string
  readonly info: string
  readonly keyLength: number
}

export type VaultKdfParameters = ScryptKdfParameters | HkdfKdfParameters

/** The master key encrypted under one KEK. */
export interface WrappedMasterKey {
  readonly algorithm: 'aes-256-gcm'
  readonly nonce: string
  readonly ciphertext: string
}

/**
 * One unlock factor's copy of the wrapped master key. Unknown extra fields are preserved so a
 * later provider (e.g. WebAuthn PRF with a credential id) can extend a slot without a format bump.
 */
export interface VaultKeySlot {
  readonly id: string
  readonly kind: string
  readonly kdf: VaultKdfParameters
  readonly wrap: WrappedMasterKey
  readonly [extra: string]: unknown
}

/** Parsed `vault.json`. Unknown top-level fields are preserved for forward compatibility. */
export interface VaultFile {
  readonly format: typeof VAULT_FORMAT
  readonly version: number
  readonly createdAt: string
  readonly slots: VaultKeySlot[]
  readonly [extra: string]: unknown
}

/** The fields a provider must decide before the wrap (the wrap AAD binds kind and id). */
export interface SlotDescriptor {
  readonly id: string
  readonly kind: string
  readonly kdf: VaultKdfParameters
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new VaultError('invalid-vault', `Invalid vault.json at ${field}: expected an object`)
  }
  return value
}

function fail(field: string, reason: string): never {
  throw new VaultError('invalid-vault', `Invalid vault.json at ${field}: ${reason}`)
}

function assertKnownFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) fail(field, `unknown field "${key}"`)
  }
}

function copyExtras(
  record: Record<string, unknown>,
  known: readonly string[],
  field: string
): Record<string, unknown> {
  const extras: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    if (known.includes(key)) continue
    if (UNSAFE_JSON_KEYS.has(key)) fail(field, `unsafe field name "${key}"`)
    extras[key] = record[key]
  }
  return extras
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
  min: number,
  max: number
): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    fail(`${field}.${key}`, 'must be an integer')
  }
  if (value < min || value > max) fail(`${field}.${key}`, `must be between ${min} and ${max}`)
  return value
}

function requireKeyLength(record: Record<string, unknown>, field: string): void {
  if (record['keyLength'] !== MASTER_KEY_BYTES) {
    fail(`${field}.keyLength`, `must be ${MASTER_KEY_BYTES}`)
  }
}

function parseKdf(value: unknown, field: string): VaultKdfParameters {
  const record = asRecord(value, field)
  const name = requireString(record, 'name', field)
  if (name === 'scrypt') {
    assertKnownFields(record, ['name', 'salt', 'n', 'r', 'p', 'keyLength'], field)
    requireKeyLength(record, field)
    const salt = decodeBase64(record['salt'], `${field}.salt`)
    if (salt.length < SALT_MIN_BYTES || salt.length > SALT_MAX_BYTES) {
      fail(`${field}.salt`, `must be ${SALT_MIN_BYTES}-${SALT_MAX_BYTES} bytes`)
    }
    const n = requireInteger(record, 'n', field, 1024, 1_048_576)
    // scrypt requires a power-of-two cost; reject before Node throws a less useful error.
    if ((n & (n - 1)) !== 0) fail(`${field}.n`, 'must be a power of two')
    const r = requireInteger(record, 'r', field, 1, 32)
    const p = requireInteger(record, 'p', field, 1, 16)
    if (128 * n * r > SCRYPT_MAX_MEMORY_BYTES) {
      fail(`${field}.n`, 'KDF parameters exceed the supported memory budget')
    }
    return { name: 'scrypt', salt: record['salt'] as string, n, r, p, keyLength: MASTER_KEY_BYTES }
  }
  if (name === 'hkdf-sha256') {
    assertKnownFields(record, ['name', 'salt', 'info', 'keyLength'], field)
    requireKeyLength(record, field)
    const salt = decodeBase64(record['salt'], `${field}.salt`)
    if (salt.length < SALT_MIN_BYTES || salt.length > SALT_MAX_BYTES) {
      fail(`${field}.salt`, `must be ${SALT_MIN_BYTES}-${SALT_MAX_BYTES} bytes`)
    }
    const info = requireString(record, 'info', field)
    if (info.length === 0 || info.length > 256) fail(`${field}.info`, 'must be 1-256 characters')
    return {
      name: 'hkdf-sha256',
      salt: record['salt'] as string,
      info,
      keyLength: MASTER_KEY_BYTES
    }
  }
  fail(`${field}.name`, `unsupported KDF "${name}"`)
}

function parseWrap(value: unknown, field: string): WrappedMasterKey {
  const record = asRecord(value, field)
  assertKnownFields(record, ['algorithm', 'nonce', 'ciphertext'], field)
  const algorithm = requireString(record, 'algorithm', field)
  if (algorithm !== WRAP_ALGORITHM) fail(`${field}.algorithm`, `must be "${WRAP_ALGORITHM}"`)
  const nonce = decodeBase64(record['nonce'], `${field}.nonce`)
  if (nonce.length !== WRAP_NONCE_BYTES) {
    fail(`${field}.nonce`, `must be ${WRAP_NONCE_BYTES} bytes`)
  }
  const ciphertext = decodeBase64(record['ciphertext'], `${field}.ciphertext`)
  if (ciphertext.length !== MASTER_KEY_BYTES + WRAP_TAG_BYTES) {
    fail(`${field}.ciphertext`, `must be ${MASTER_KEY_BYTES + WRAP_TAG_BYTES} bytes`)
  }
  return {
    algorithm: WRAP_ALGORITHM,
    nonce: record['nonce'] as string,
    ciphertext: record['ciphertext'] as string
  }
}

/**
 * Validates the extension fields of the slot kinds this build knows. Other (future) kinds are
 * accepted with only the generic structure checked: rejecting them would make a vault written by a
 * newer build unreadable here, which is exactly what the slot-extension design is meant to avoid.
 */
function assertKnownSlotExtras(slot: VaultKeySlot, field: string): void {
  if (slot.kind !== PRF_SLOT_KIND) return
  const credentialId = slot['credentialId']
  if (
    typeof credentialId !== 'string' ||
    credentialId.length === 0 ||
    credentialId.length > CREDENTIAL_ID_MAX_LENGTH
  ) {
    fail(
      `${field}.credentialId`,
      `must be a non-empty string of at most ${CREDENTIAL_ID_MAX_LENGTH} characters`
    )
  }
}

function parseSlot(value: unknown, field: string): VaultKeySlot {
  const record = asRecord(value, field)
  const id = requireString(record, 'id', field)
  if (!UUID_RE.test(id)) fail(`${field}.id`, 'must be a UUID')
  const kind = requireString(record, 'kind', field)
  if (!SLOT_KIND_RE.test(kind)) fail(`${field}.kind`, 'must be a lowercase key-slot kind')
  const kdf = parseKdf(record['kdf'], `${field}.kdf`)
  const wrap = parseWrap(record['wrap'], `${field}.wrap`)
  const extras = copyExtras(record, ['id', 'kind', 'kdf', 'wrap'], field)
  const slot: VaultKeySlot = { ...extras, id, kind, kdf, wrap }
  assertKnownSlotExtras(slot, field)
  return slot
}

/**
 * Parses and validates vault.json text (or an already-parsed JSON value). Throws a `VaultError`
 * with an explicit code for every structural problem: invalid JSON (`invalid-vault`), unsupported
 * version (`unsupported-version`), missing required slots (`missing-slot`) and non-canonical base64
 * (`invalid-base64`). Never returns a partially validated vault.
 */
export function parseVaultFile(input: string | unknown): VaultFile {
  let value: unknown = input
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input)
    } catch {
      throw new VaultError('invalid-vault', 'Invalid vault.json: the file is not valid JSON')
    }
  }
  const record = asRecord(value, '<root>')
  const format = requireString(record, 'format', '<root>')
  if (format !== VAULT_FORMAT) fail('format', `must be "${VAULT_FORMAT}"`)
  const version = record['version']
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    fail('version', 'must be an integer')
  }
  if (version !== VAULT_FORMAT_VERSION) {
    throw new VaultError(
      'unsupported-version',
      `Unsupported vault format version ${version}; this build supports version ${VAULT_FORMAT_VERSION}`
    )
  }
  const createdAt = requireString(record, 'createdAt', '<root>')
  if (!ISO_TIMESTAMP_RE.test(createdAt) || Number.isNaN(Date.parse(createdAt))) {
    fail('createdAt', 'must be an ISO-8601 UTC timestamp')
  }
  const rawSlots = record['slots']
  if (!Array.isArray(rawSlots)) fail('slots', 'must be an array')
  if (rawSlots.length === 0) fail('slots', 'must contain at least one key slot')
  const slots: VaultKeySlot[] = []
  const ids = new Set<string>()
  for (let index = 0; index < rawSlots.length; index += 1) {
    const slot = parseSlot(rawSlots[index], `slots[${index}]`)
    if (ids.has(slot.id)) fail(`slots[${index}].id`, 'duplicate slot id')
    ids.add(slot.id)
    slots.push(slot)
  }
  // Both factors are enrolled when a vault is created; an unlock factor whose slot is missing must
  // fail with a configuration error instead of falling through to "wrong passphrase".
  const kinds = new Set(slots.map((slot) => slot.kind))
  if (!kinds.has('passphrase')) {
    throw new VaultError('missing-slot', 'vault.json is missing the required "passphrase" key slot')
  }
  if (!kinds.has('recovery-code')) {
    throw new VaultError(
      'missing-slot',
      'vault.json is missing the required "recovery-code" key slot'
    )
  }
  const extras = copyExtras(record, ['format', 'version', 'createdAt', 'slots'], '<root>')
  return { ...extras, format: VAULT_FORMAT, version, createdAt, slots }
}

function orderedKdf(kdf: VaultKdfParameters): Record<string, unknown> {
  if (kdf.name === 'scrypt') {
    return {
      name: kdf.name,
      salt: kdf.salt,
      n: kdf.n,
      r: kdf.r,
      p: kdf.p,
      keyLength: kdf.keyLength
    }
  }
  return { name: kdf.name, salt: kdf.salt, info: kdf.info, keyLength: kdf.keyLength }
}

function orderedSlot(slot: VaultKeySlot): Record<string, unknown> {
  const extras = copyExtras(
    slot as unknown as Record<string, unknown>,
    ['id', 'kind', 'kdf', 'wrap'],
    'slot'
  )
  return {
    id: slot.id,
    kind: slot.kind,
    kdf: orderedKdf(slot.kdf),
    wrap: {
      algorithm: slot.wrap.algorithm,
      nonce: slot.wrap.nonce,
      ciphertext: slot.wrap.ciphertext
    },
    ...extras
  }
}

/**
 * Serialises a vault file deterministically: known fields in a fixed order, extension fields
 * sorted, two-space indentation and a trailing newline. The same vault always produces the same
 * bytes, so a vault.json diff only shows real changes.
 */
export function serializeVaultFile(vault: VaultFile): string {
  const extras = copyExtras(
    vault as unknown as Record<string, unknown>,
    ['format', 'version', 'createdAt', 'slots'],
    '<root>'
  )
  const ordered = {
    format: VAULT_FORMAT,
    version: VAULT_FORMAT_VERSION,
    createdAt: vault.createdAt,
    slots: vault.slots.map(orderedSlot),
    ...extras
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

function wrapAad(kind: string, id: string): Buffer {
  return Buffer.from(`${WRAP_AAD_PREFIX}|${kind}|${id}`, 'utf8')
}

function assertKey(value: Buffer, label: string): void {
  if (!Buffer.isBuffer(value) || value.length !== MASTER_KEY_BYTES) {
    throw new VaultError('invalid-argument', `${label} must be ${MASTER_KEY_BYTES} bytes`)
  }
}

/**
 * Encrypts the 32-byte master key under a KEK and returns the slot. The nonce is random and the
 * AAD binds the slot kind and id, so a wrapped key cannot be copied into another slot.
 */
export function wrapMasterKey(
  masterKey: Buffer,
  kek: Buffer,
  descriptor: SlotDescriptor
): VaultKeySlot {
  assertKey(masterKey, 'Master key')
  assertKey(kek, 'Key-encryption key')
  if (typeof descriptor.id !== 'string' || descriptor.id.length === 0) {
    throw new VaultError('invalid-argument', 'A key slot requires an id')
  }
  const nonce = randomBytes(WRAP_NONCE_BYTES)
  const cipher = createCipheriv(WRAP_ALGORITHM, kek, nonce)
  cipher.setAAD(wrapAad(descriptor.kind, descriptor.id))
  const body = Buffer.concat([cipher.update(masterKey), cipher.final(), cipher.getAuthTag()])
  return {
    id: descriptor.id,
    kind: descriptor.kind,
    kdf: descriptor.kdf,
    wrap: {
      algorithm: WRAP_ALGORITHM,
      nonce: encodeBase64(nonce),
      ciphertext: encodeBase64(body)
    }
  }
}

/**
 * Decrypts the master key from a slot with a derived KEK. A malformed slot is a vault-format error;
 * a failed GCM check is reported as `invalid-factor` so a wrong passphrase is indistinguishable from
 * a wrong recovery code.
 */
export function unwrapMasterKey(slot: VaultKeySlot, kek: Buffer): Buffer {
  assertKey(kek, 'Key-encryption key')
  if (!isRecord(slot) || typeof slot.id !== 'string' || typeof slot.kind !== 'string') {
    throw new VaultError('invalid-vault', 'Invalid vault.json key slot')
  }
  if (!isRecord(slot.wrap) || slot.wrap.algorithm !== WRAP_ALGORITHM) {
    throw new VaultError('invalid-vault', 'Invalid vault.json key slot: unsupported wrap algorithm')
  }
  const nonce = decodeBase64(slot.wrap.nonce, `slot ${slot.id} wrap.nonce`)
  const body = decodeBase64(slot.wrap.ciphertext, `slot ${slot.id} wrap.ciphertext`)
  if (nonce.length !== WRAP_NONCE_BYTES) {
    throw new VaultError('invalid-vault', 'Invalid vault.json key slot: bad wrap nonce length')
  }
  if (body.length !== MASTER_KEY_BYTES + WRAP_TAG_BYTES) {
    throw new VaultError('invalid-vault', 'Invalid vault.json key slot: bad wrap ciphertext length')
  }
  const ciphertext = body.subarray(0, MASTER_KEY_BYTES)
  const tag = body.subarray(MASTER_KEY_BYTES)
  try {
    const decipher = createDecipheriv(WRAP_ALGORITHM, kek, nonce)
    decipher.setAAD(wrapAad(slot.kind, slot.id))
    decipher.setAuthTag(tag)
    const masterKey = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    if (masterKey.length !== MASTER_KEY_BYTES) {
      throw new VaultError('invalid-vault', 'Invalid vault.json key slot: bad master key length')
    }
    return masterKey
  } catch (error) {
    if (error instanceof VaultError) throw error
    throw new VaultError(
      'invalid-factor',
      'Unlock failed: the unlock factor does not match this vault'
    )
  }
}
