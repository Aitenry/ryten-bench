/**
 * Envelope encryption for payloads (sync changes, backups, plugin blobs).
 *
 * The on-disk/wire format is a compact, self-describing string with three dot-separated parts:
 *
 * ```
 * v1.<base64url nonce>.<base64url ciphertext||GCM tag>
 * ```
 *
 * - AES-256-GCM with a fresh random 96-bit nonce per message and a 128-bit tag;
 * - the encryption key is derived from the 32-byte vault master key with HKDF-SHA256 and a
 *   purpose-specific `info`, so an envelope cannot be confused with a profile container chunk;
 * - the caller-supplied associated data is authenticated but not encrypted; opening with different
 *   AAD, a different master key, or a modified envelope fails closed with `decryption-failed`.
 *
 * The version prefix is mandatory: future algorithms must use a new prefix instead of changing the
 * meaning of `v1`.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { MASTER_KEY_BYTES, decodeBase64Url, encodeBase64Url } from './encoding.ts'
import { VaultError } from './errors.ts'

export const ENVELOPE_VERSION = 1

const ENVELOPE_PREFIX = 'v1'
const ENVELOPE_PARTS = 3
const NONCE_BYTES = 12
const TAG_BYTES = 16
const ENVELOPE_KEY_INFO = 'rytenbench/vault/v1/envelope'
const HKDF_EMPTY_SALT = Buffer.alloc(0)

/** Derives a purpose-specific 32-byte AEAD key from the vault master key. */
function deriveEnvelopeKey(masterKey: Buffer): Buffer {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
    throw new VaultError('invalid-argument', `Master key must be ${MASTER_KEY_BYTES} bytes`)
  }
  const derived = hkdfSync(
    'sha256',
    masterKey,
    HKDF_EMPTY_SALT,
    Buffer.from(ENVELOPE_KEY_INFO, 'utf8'),
    MASTER_KEY_BYTES
  )
  return Buffer.from(derived)
}

function invalidEnvelope(reason: string): never {
  throw new VaultError('invalid-envelope', `Invalid payload envelope: ${reason}`)
}

/**
 * Encrypts `plaintext` under the master key and authenticates `aad`. Returns the envelope string.
 * Strings are encoded as UTF-8; binary callers pass a Uint8Array/Buffer.
 */
export function sealPayload(
  masterKey: Buffer,
  plaintext: string | Uint8Array,
  aad: string
): string {
  if (typeof aad !== 'string') {
    throw new VaultError('invalid-argument', 'Associated data must be a string')
  }
  const plaintextBytes =
    typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : Buffer.from(plaintext)
  const key = deriveEnvelopeKey(masterKey)
  try {
    const nonce = randomBytes(NONCE_BYTES)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(aad, 'utf8'))
    const body = Buffer.concat([cipher.update(plaintextBytes), cipher.final(), cipher.getAuthTag()])
    return `${ENVELOPE_PREFIX}.${encodeBase64Url(nonce)}.${encodeBase64Url(body)}`
  } finally {
    key.fill(0)
  }
}

/**
 * Decrypts and authenticates an envelope produced by `sealPayload`. Malformed envelope strings are
 * reported as `invalid-envelope` with the offending field named; a well-formed envelope that fails
 * authentication (tampered ciphertext, wrong AAD, wrong key) is reported as `decryption-failed`.
 */
export function openPayload(masterKey: Buffer, envelope: string, aad: string): Buffer {
  if (typeof envelope !== 'string') invalidEnvelope('the envelope must be a string')
  if (typeof aad !== 'string') {
    throw new VaultError('invalid-argument', 'Associated data must be a string')
  }
  const parts = envelope.split('.')
  if (parts.length !== ENVELOPE_PARTS) {
    invalidEnvelope('expected three dot-separated parts (version.nonce.ciphertext)')
  }
  const [prefix, noncePart, cipherPart] = parts
  if (prefix !== ENVELOPE_PREFIX) {
    invalidEnvelope(`unsupported envelope version "${prefix}"`)
  }
  const nonce = decodeBase64Url(noncePart, 'the envelope nonce', 'invalid-envelope')
  if (nonce.length !== NONCE_BYTES) {
    invalidEnvelope(`the nonce must be ${NONCE_BYTES} bytes`)
  }
  const body = decodeBase64Url(cipherPart, 'the envelope ciphertext', 'invalid-envelope')
  if (body.length < TAG_BYTES) {
    invalidEnvelope('the ciphertext is shorter than the authentication tag')
  }
  const key = deriveEnvelopeKey(masterKey)
  try {
    const ciphertext = body.subarray(0, body.length - TAG_BYTES)
    const tag = body.subarray(body.length - TAG_BYTES)
    const decipher = createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAAD(Buffer.from(aad, 'utf8'))
    decipher.setAuthTag(tag)
    try {
      return Buffer.concat([decipher.update(ciphertext), decipher.final()])
    } catch {
      throw new VaultError(
        'decryption-failed',
        'Payload authentication failed: wrong master key, wrong associated data or tampered envelope'
      )
    }
  } finally {
    key.fill(0)
  }
}
