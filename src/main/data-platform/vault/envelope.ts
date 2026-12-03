/**
 * Envelope encryption for payloads (sync changes, backups, plugin blobs, database snapshots).
 *
 * Two interchangeable encodings share one AEAD implementation:
 *
 * - **string envelope** (the public on-disk/wire format used so far): a compact, self-describing
 *   string with three dot-separated parts:
 *
 *   ```
 *   v1.<base64url nonce>.<base64url ciphertext||GCM tag>
 *   ```
 *
 * - **binary envelope** (added for whole-database snapshots): the same ciphertext without the
 *   base64 pass, which saves 33% on disk and CPU for multi-MB payloads:
 *
 *   ```
 *   <1-byte version = 0x01> <12-byte nonce> <ciphertext||16-byte GCM tag>
 *   ```
 *
 * Both derive the same encryption key from the 32-byte vault master key with HKDF-SHA256 and the
 * purpose-specific `info`, use AES-256-GCM with a fresh random 96-bit nonce per message and a
 * 128-bit tag, and authenticate the caller-supplied associated data. An envelope cannot be confused
 * with a profile container chunk (the key derivation info differs) and the two encodings cannot be
 * confused either (the binary form has an explicit version byte; the string form an ASCII prefix).
 *
 * The version prefix/byte is mandatory: future algorithms must use a new value instead of changing
 * the meaning of version 1.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { MASTER_KEY_BYTES, decodeBase64Url, encodeBase64Url } from './encoding.ts'
import { VaultError } from './errors.ts'

export const ENVELOPE_VERSION = 1

/** First byte of a binary envelope; it is the version of the binary encoding itself. */
export const BINARY_ENVELOPE_VERSION = 1

const ENVELOPE_PREFIX = 'v1'
const ENVELOPE_PARTS = 3
const NONCE_BYTES = 12
const TAG_BYTES = 16
const ENVELOPE_KEY_INFO = 'rytenbench/vault/v1/envelope'
const HKDF_EMPTY_SALT = Buffer.alloc(0)

/** Length of the unpadded base64url encoding of `bytes` bytes (the envelope's part encoding). */
function base64UrlLength(bytes: number): number {
  return Math.ceil(bytes / 3) * 4
}

/**
 * Exact byte length of the string envelope `sealPayload` produces for a plaintext of this size.
 *
 * The AEAD ciphertext is the plaintext plus the GCM tag, and the envelope is
 * `v1.<base64url nonce>.<base64url ciphertext||tag>`; no key material is needed to compute the
 * length, which is what lets the sync transport budget a payload **before** sealing it.
 */
export function sealedEnvelopeLength(plaintextBytes: number): number {
  if (!Number.isSafeInteger(plaintextBytes) || plaintextBytes < 0) {
    throw new RangeError('A plaintext length must be a non-negative safe integer')
  }
  return (
    ENVELOPE_PREFIX.length +
    1 +
    base64UrlLength(NONCE_BYTES) +
    1 +
    base64UrlLength(plaintextBytes + TAG_BYTES)
  )
}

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

/** Normalises the plaintext argument of the seal functions (strings are UTF-8). */
function plaintextBytes(plaintext: string | Uint8Array): Buffer {
  return typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : Buffer.from(plaintext)
}

/** AEAD seal without an encoding; the returned parts are encoded by the caller. */
function sealParts(
  masterKey: Buffer,
  plaintext: string | Uint8Array,
  aad: string
): { nonce: Buffer; body: Buffer } {
  if (typeof aad !== 'string') {
    throw new VaultError('invalid-argument', 'Associated data must be a string')
  }
  const bytes = plaintextBytes(plaintext)
  const key = deriveEnvelopeKey(masterKey)
  try {
    const nonce = randomBytes(NONCE_BYTES)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(aad, 'utf8'))
    const body = Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()])
    return { nonce, body }
  } finally {
    key.fill(0)
  }
}

/**
 * AEAD open of already-decoded parts. `body` must contain ciphertext followed by the GCM tag.
 * Authentication failures always surface as `decryption-failed`, never as a distinguishable
 * "wrong key" vs "tampered" error.
 */
function openParts(masterKey: Buffer, nonce: Buffer, body: Buffer, aad: string): Buffer {
  if (typeof aad !== 'string') {
    throw new VaultError('invalid-argument', 'Associated data must be a string')
  }
  if (nonce.length !== NONCE_BYTES) {
    invalidEnvelope(`the nonce must be ${NONCE_BYTES} bytes`)
  }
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

/**
 * Encrypts `plaintext` under the master key and authenticates `aad`. Returns the envelope string.
 * Strings are encoded as UTF-8; binary callers pass a Uint8Array/Buffer.
 */
export function sealPayload(
  masterKey: Buffer,
  plaintext: string | Uint8Array,
  aad: string
): string {
  const { nonce, body } = sealParts(masterKey, plaintext, aad)
  return `${ENVELOPE_PREFIX}.${encodeBase64Url(nonce)}.${encodeBase64Url(body)}`
}

/**
 * Encrypts `plaintext` under the master key and authenticates `aad`, returning the binary envelope
 * (`0x01 || nonce || ciphertext||tag`). Used for large payloads where the base64 pass is wasted
 * bytes and CPU; `sealPayload` remains the string form used by the public vault formats.
 */
export function sealPayloadBytes(
  masterKey: Buffer,
  plaintext: string | Uint8Array,
  aad: string
): Buffer {
  const { nonce, body } = sealParts(masterKey, plaintext, aad)
  return Buffer.concat([Buffer.from([BINARY_ENVELOPE_VERSION]), nonce, body])
}

/**
 * Decrypts and authenticates an envelope produced by `sealPayload`. Malformed envelope strings are
 * reported as `invalid-envelope` with the offending field named; a well-formed envelope that fails
 * authentication (tampered ciphertext, wrong AAD, wrong key) is reported as `decryption-failed`.
 */
export function openPayload(masterKey: Buffer, envelope: string, aad: string): Buffer {
  if (typeof envelope !== 'string') invalidEnvelope('the envelope must be a string')
  const parts = envelope.split('.')
  if (parts.length !== ENVELOPE_PARTS) {
    invalidEnvelope('expected three dot-separated parts (version.nonce.ciphertext)')
  }
  const [prefix, noncePart, cipherPart] = parts
  if (prefix !== ENVELOPE_PREFIX) {
    invalidEnvelope(`unsupported envelope version "${prefix}"`)
  }
  const nonce = decodeBase64Url(noncePart, 'the envelope nonce', 'invalid-envelope')
  const body = decodeBase64Url(cipherPart, 'the envelope ciphertext', 'invalid-envelope')
  return openParts(masterKey, nonce, body, aad)
}

/**
 * Decrypts and authenticates a binary envelope produced by `sealPayloadBytes`.
 *
 * A buffer that is too short, starts with an unknown version byte, or is not a byte buffer at all
 * is reported as `invalid-envelope`; a well-formed envelope that fails authentication is reported
 * as `decryption-failed`.
 */
export function openPayloadBytes(masterKey: Buffer, envelope: Uint8Array, aad: string): Buffer {
  if (!(envelope instanceof Uint8Array)) {
    invalidEnvelope('the binary envelope must be a byte buffer')
  }
  const bytes = Buffer.from(envelope.buffer, envelope.byteOffset, envelope.byteLength)
  if (bytes.length < 1 + NONCE_BYTES + TAG_BYTES) {
    invalidEnvelope('the binary envelope is shorter than version + nonce + tag')
  }
  const version = bytes[0]
  if (version !== BINARY_ENVELOPE_VERSION) {
    invalidEnvelope(`unsupported binary envelope version ${version}`)
  }
  const nonce = Buffer.from(bytes.subarray(1, 1 + NONCE_BYTES))
  const body = Buffer.from(bytes.subarray(1 + NONCE_BYTES))
  return openParts(masterKey, nonce, body, aad)
}
