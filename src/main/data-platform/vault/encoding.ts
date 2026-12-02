/**
 * Encoding helpers for the vault format.
 *
 * Two properties matter for security:
 * - decoding is strict. `Buffer.from(value, 'base64')` silently ignores invalid characters and
 *   non-canonical trailing bits, so a tampered vault.json could decode to a valid-looking but
 *   different value. Every decoder here round-trips the value and rejects anything that is not
 *   canonical.
 * - the recovery code is rendered with Crockford base32, which omits the visually ambiguous
 *   letters I, L, O and U. Decoding accepts the common substitutions (I/L → 1, O → 0) so a user
 *   copying the code by hand from paper still unlocks the vault.
 */
import { VaultError, type VaultErrorCode } from './errors.ts'

/** Fixed length of the vault master key in bytes. */
export const MASTER_KEY_BYTES = 32
/** Fixed length of a recovery code in bytes (the RFC calls for 32 random bytes). */
export const RECOVERY_CODE_BYTES = 32

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/

/** Canonical standard base64 (with padding), used inside vault.json. */
export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

/**
 * Strictly decodes standard base64. Rejects non-strings, empty strings, illegal characters, bad
 * padding and non-canonical trailing bits. `field` is included in the diagnostic so a corrupt
 * vault file is easy to locate.
 */
export function decodeBase64(
  value: unknown,
  field: string,
  code: VaultErrorCode = 'invalid-base64'
): Buffer {
  if (typeof value !== 'string' || value.length === 0 || !BASE64_RE.test(value)) {
    throw new VaultError(code, `${field} is not valid base64`)
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0 || bytes.toString('base64') !== value) {
    throw new VaultError(code, `${field} is not canonical base64`)
  }
  return bytes
}

/** Canonical unpadded base64url, used by the payload envelope. */
export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

/** Strictly decodes unpadded base64url. */
export function decodeBase64Url(
  value: unknown,
  field: string,
  code: VaultErrorCode = 'invalid-base64'
): Buffer {
  if (typeof value !== 'string' || value.length === 0 || !BASE64URL_RE.test(value)) {
    throw new VaultError(code, `${field} is not valid base64url`)
  }
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length === 0 || bytes.toString('base64url') !== value) {
    throw new VaultError(code, `${field} is not canonical base64url`)
  }
  return bytes
}

// Crockford base32: no I, L, O, U. Input side also accepts the usual substitutions.
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CROCKFORD_VALUES: Readonly<Record<string, number>> = (() => {
  const values: Record<string, number> = {}
  for (let index = 0; index < CROCKFORD_ALPHABET.length; index += 1) {
    values[CROCKFORD_ALPHABET[index]] = index
  }
  values['I'] = 1
  values['L'] = 1
  values['O'] = 0
  return values
})()

/** Number of base32 symbols a 32-byte recovery code occupies (52 across 4 padding bits). */
export const RECOVERY_CODE_SYMBOLS = 52

/** Renders 32 random bytes as a 52-symbol Crockford base32 string (no separators). */
export function encodeRecoveryCode(bytes: Uint8Array): string {
  if (bytes.length !== RECOVERY_CODE_BYTES) {
    throw new VaultError(
      'invalid-argument',
      `A recovery code must be ${RECOVERY_CODE_BYTES} bytes (received ${bytes.length})`
    )
  }
  let output = ''
  let accumulator = 0
  let bits = 0
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      output += CROCKFORD_ALPHABET[(accumulator >>> bits) & 31]
    }
    accumulator &= bits === 0 ? 0 : (1 << bits) - 1
  }
  if (bits > 0) output += CROCKFORD_ALPHABET[(accumulator << (5 - bits)) & 31]
  return output
}

/**
 * Normalises user input to the canonical 52-symbol form: uppercase, separators removed and the
 * ambiguous Crockford substitutions applied. Throws for the wrong length or unknown symbols.
 */
export function normalizeRecoveryCode(value: unknown): string {
  if (typeof value !== 'string') {
    throw new VaultError('invalid-argument', 'A recovery code must be a string')
  }
  const cleaned = value
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .split('')
    .map((symbol) => (symbol === 'I' || symbol === 'L' ? '1' : symbol === 'O' ? '0' : symbol))
    .join('')
  if (cleaned.length !== RECOVERY_CODE_SYMBOLS) {
    throw new VaultError(
      'invalid-argument',
      `A recovery code must contain ${RECOVERY_CODE_SYMBOLS} symbols (received ${cleaned.length})`
    )
  }
  for (const symbol of cleaned) {
    if (!(symbol in CROCKFORD_VALUES)) {
      throw new VaultError('invalid-argument', 'A recovery code contains a symbol outside base32')
    }
  }
  return cleaned
}

/** Decodes a user-supplied recovery code back to the original 32 bytes. */
export function decodeRecoveryCode(value: unknown): Buffer {
  const canonical = normalizeRecoveryCode(value)
  const bytes: number[] = []
  let accumulator = 0
  let bits = 0
  for (const symbol of canonical) {
    accumulator = (accumulator << 5) | CROCKFORD_VALUES[symbol]
    bits += 5
    while (bits >= 8) {
      bits -= 8
      bytes.push((accumulator >>> bits) & 0xff)
    }
    accumulator &= bits === 0 ? 0 : (1 << bits) - 1
  }
  // 52 * 5 = 260 bits, but only 32 bytes (256 bits) are meaningful: the final 4 bits are padding
  // and must be zero, otherwise the code is not one this encoder produced.
  if (bits >= 5 || accumulator !== 0) {
    throw new VaultError('invalid-argument', 'A recovery code has invalid trailing padding')
  }
  return Buffer.from(bytes)
}

/** Formats a canonical 52-symbol code for display/storage: groups of four, dash separated. */
export function formatRecoveryCode(code: string): string {
  const canonical = normalizeRecoveryCode(code)
  return canonical.match(/.{1,4}/g)?.join('-') ?? canonical
}
