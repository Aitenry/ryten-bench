/**
 * WebAuthn PRF unlock factor.
 *
 * The renderer runs a platform-authenticator assertion with the WebAuthn `prf` extension and passes
 * the 32-byte PRF output back to the main process together with the credential id. Anyone who does
 * not hold the authenticator cannot predict that output, so — like the recovery code — it only
 * needs a fast KDF:
 *
 *   KEK = HKDF-SHA256(prfOutput, per-slot random 16-byte salt, info="rytenbench/vault/v1/prf")
 *
 * and that KEK wraps the vault master key with AES-256-GCM using the same wrap format and AAD
 * conventions (`rytenbench/vault/v1/wrap|<kind>|<slotId>`) as the passphrase and recovery slots.
 * The PRF output itself is never stored or logged: vault.json keeps only the credential id, the
 * HKDF salt and the wrapped master key. A per-slot random salt is still used so two vaults enrolled
 * with the same credential (and therefore the same PRF output) derive different KEKs.
 *
 * Failure policy: a wrong, missing or malformed PRF output, or a credential id that does not match
 * the slot, is reported as the generic `invalid-factor` error — exactly like a wrong passphrase.
 * Slots are only created from a successful interactive enrollment through
 * `VaultService.addPrfSlot`, so this provider declares `enrollsAtInitialization = false`.
 */
import { hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { MASTER_KEY_BYTES, decodeBase64, decodeBase64Url } from './encoding.ts'
import { VaultError } from './errors.ts'
import type { CreatedKeySlot, KeyProvider, PrfUnlockFactor, UnlockFactor } from './key-provider.ts'
import { PRF_SLOT_KIND, unwrapMasterKey, wrapMasterKey, type VaultKeySlot } from './vault-file.ts'

/** HKDF `info` value stored in a PRF slot; separates this key from every other vault key. */
export const PRF_KDF_INFO = 'rytenbench/vault/v1/prf'
/** The WebAuthn PRF extension returns 32 bytes; anything else is not a usable factor. */
export const PRF_OUTPUT_BYTES = 32
/**
 * The WebAuthn credential id is kept as the renderer's base64url string (opaque otherwise).
 * WebAuthn caps the raw id at 1023 bytes, so its base64url form is at most 1364 characters.
 */
export const PRF_CREDENTIAL_ID_MAX_LENGTH = 1364
const SALT_BYTES = 16

/** Convenience constructor; the literal object is equally valid. */
export function prfFactor(credentialId: string, prfOutput: string): PrfUnlockFactor {
  return { kind: PRF_SLOT_KIND, credentialId, prfOutput }
}

/** GCM authentication failure: never says which part of the factor was wrong. */
function invalidFactor(): VaultError {
  return new VaultError(
    'invalid-factor',
    'Unlock failed: the unlock factor does not match this vault'
  )
}

function deriveKek(prfOutput: Buffer, salt: Buffer, info: string): Buffer {
  const derived = hkdfSync('sha256', prfOutput, salt, Buffer.from(info, 'utf8'), MASTER_KEY_BYTES)
  return Buffer.from(derived)
}

/**
 * Strictly decodes the base64/base64url PRF output. The renderer sends unpadded base64url; standard
 * base64 is accepted as well so scripts and tests can reuse `Buffer.toString('base64')`. Returns
 * `null` for anything that is not exactly 32 bytes; never throws with the rejected content in the
 * message.
 */
function decodePrfOutput(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length === 0) return null
  let bytes: Buffer | null = null
  try {
    bytes = decodeBase64Url(value, 'WebAuthn PRF output')
  } catch {
    bytes = null
  }
  if (bytes === null) {
    try {
      bytes = decodeBase64(value, 'WebAuthn PRF output')
    } catch {
      return null
    }
  }
  if (bytes.length !== PRF_OUTPUT_BYTES) {
    bytes.fill(0)
    return null
  }
  return bytes
}

function requirePrfOutput(value: unknown, code: 'invalid-factor' | 'invalid-argument'): Buffer {
  const bytes = decodePrfOutput(value)
  if (bytes === null) {
    if (code === 'invalid-factor') throw invalidFactor()
    throw new VaultError(
      'invalid-argument',
      `A WebAuthn PRF output must be ${PRF_OUTPUT_BYTES} bytes encoded as base64 or base64url`
    )
  }
  return bytes
}

/**
 * True when `value` is a non-empty credential id within the WebAuthn length bound. Exported for the
 * IPC request validation, which must reject a malformed request before touching the vault.
 */
export function isValidPrfCredentialId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= PRF_CREDENTIAL_ID_MAX_LENGTH
  )
}

/**
 * True when `value` is a base64/base64url encoded 32-byte PRF output. Never throws and never keeps
 * the decoded bytes around (they are secret-equivalent and zeroed before returning).
 */
export function isValidPrfOutput(value: unknown): value is string {
  const bytes = decodePrfOutput(value)
  if (bytes === null) return false
  bytes.fill(0)
  return true
}

function requireCredentialId(value: unknown): string {
  if (!isValidPrfCredentialId(value)) {
    throw new VaultError(
      'invalid-argument',
      `A WebAuthn credential id must be a non-empty string of at most ${PRF_CREDENTIAL_ID_MAX_LENGTH} characters`
    )
  }
  return value
}

export class PrfKeyProvider implements KeyProvider {
  readonly kind = PRF_SLOT_KIND
  /** PRF slots need a real platform-authenticator assertion, so `initialize` cannot create them. */
  readonly enrollsAtInitialization = false

  /**
   * Routes a `webauthn-prf` factor to this provider as soon as a credential id is present. The
   * secret parts (a 32-byte PRF output) are validated by `unwrap`/`createSlot` and fail as
   * `invalid-factor`, so a missing or malformed output is indistinguishable from a wrong one.
   */
  supports(factor: UnlockFactor): factor is PrfUnlockFactor {
    return (
      factor !== null &&
      typeof factor === 'object' &&
      factor.kind === this.kind &&
      typeof (factor as { credentialId?: unknown }).credentialId === 'string' &&
      (factor as { credentialId: string }).credentialId.length > 0
    )
  }

  /** Wraps `masterKey` with a KEK derived from the caller's PRF output. */
  async createSlot(masterKey: Buffer, factor: UnlockFactor | null): Promise<CreatedKeySlot> {
    if (factor === null || factor.kind !== this.kind) {
      throw new VaultError(
        'invalid-argument',
        'The WebAuthn PRF key provider requires a PRF unlock factor'
      )
    }
    const credentialId = requireCredentialId((factor as { credentialId?: unknown }).credentialId)
    const prfOutput = requirePrfOutput(
      (factor as { prfOutput?: unknown }).prfOutput,
      'invalid-argument'
    )
    const salt = randomBytes(SALT_BYTES)
    const kek = deriveKek(prfOutput, salt, PRF_KDF_INFO)
    try {
      const wrapped = wrapMasterKey(masterKey, kek, {
        id: randomUUID(),
        kind: this.kind,
        kdf: {
          name: 'hkdf-sha256',
          salt: salt.toString('base64'),
          info: PRF_KDF_INFO,
          keyLength: MASTER_KEY_BYTES
        }
      })
      // The credential id is the slot's extension field: it is needed to ask the authenticator for
      // the right assertion, and it is public.
      return { slot: { ...wrapped, credentialId }, revealedSecret: null }
    } finally {
      prfOutput.fill(0)
      kek.fill(0)
    }
  }

  async unwrap(slot: VaultKeySlot, factor: UnlockFactor): Promise<Buffer> {
    if (slot.kind !== this.kind) {
      throw new VaultError(
        'invalid-argument',
        'The WebAuthn PRF key provider received another slot kind'
      )
    }
    if (factor === null || typeof factor !== 'object' || factor.kind !== this.kind) {
      throw new VaultError(
        'invalid-argument',
        'The WebAuthn PRF key provider requires a PRF unlock factor'
      )
    }
    const kdf = slot.kdf
    if (kdf.name !== 'hkdf-sha256') {
      throw new VaultError('invalid-vault', 'A WebAuthn PRF slot must use the hkdf-sha256 KDF')
    }
    if (kdf.info !== PRF_KDF_INFO) {
      throw new VaultError(
        'invalid-vault',
        'A WebAuthn PRF slot has an unexpected HKDF info string'
      )
    }
    const slotCredentialId = slot['credentialId']
    if (
      typeof slotCredentialId !== 'string' ||
      slotCredentialId.length === 0 ||
      slotCredentialId.length > PRF_CREDENTIAL_ID_MAX_LENGTH
    ) {
      throw new VaultError('invalid-vault', 'A WebAuthn PRF slot is missing its credential id')
    }
    // The factor must name the credential the slot was enrolled with. A mismatched id is a failed
    // unlock (not a caller bug), so it uses the indistinguishable generic error.
    const factorCredentialId = (factor as { credentialId?: unknown }).credentialId
    if (typeof factorCredentialId !== 'string' || factorCredentialId !== slotCredentialId) {
      throw invalidFactor()
    }
    const prfOutput = requirePrfOutput(
      (factor as { prfOutput?: unknown }).prfOutput,
      'invalid-factor'
    )
    const salt = decodeBase64(kdf.salt, 'vault.json WebAuthn PRF slot kdf.salt')
    const kek = deriveKek(prfOutput, salt, kdf.info)
    try {
      return unwrapMasterKey(slot, kek)
    } finally {
      prfOutput.fill(0)
      kek.fill(0)
    }
  }
}
