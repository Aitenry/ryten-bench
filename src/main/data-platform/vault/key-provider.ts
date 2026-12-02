/**
 * Port: how an unlock factor derives a key-encryption key (KEK) and wraps/unwraps the vault master
 * key (MK).
 *
 * The vault format is deliberately provider-agnostic: every slot stores its KDF parameters and the
 * MK wrapped under that KDF's output. WebAuthn PRF therefore is just another provider that writes a
 * slot of its own `kind` (with the credential id in its extension fields); the file format, the
 * required passphrase/recovery slots and existing vaults stay unchanged.
 *
 * Implementations must:
 * - accept only the factor kinds they declare via `supports`;
 * - return a fresh 32-byte MK buffer from `unwrap` and never cache it;
 * - turn any authentication failure into `VaultError('invalid-factor')` with the generic message
 *   (no detail about which part failed, no secret material);
 * - zero derived KEK buffers after use.
 */
import type { VaultKeySlot } from './vault-file.ts'

/** A passphrase unlock factor. Strings are normalised to NFKC before KDF use. */
export interface PassphraseUnlockFactor {
  readonly kind: 'passphrase'
  readonly passphrase: string
}

/** A one-time recovery-code unlock factor (Crockford base32 as shown at setup). */
export interface RecoveryCodeUnlockFactor {
  readonly kind: 'recovery-code'
  readonly code: string
}

/**
 * A WebAuthn platform-authenticator PRF unlock factor.
 *
 * Both values come from the renderer after the user completed a real platform-authenticator
 * assertion: `credentialId` is the base64url credential id chosen at enrollment and `prfOutput` is
 * the 32-byte PRF result (base64 or base64url) for the vault's fixed PRF evaluation salt. The PRF
 * output is secret-equivalent, so it is only held while unwrapping and never persisted.
 */
export interface PrfUnlockFactor {
  readonly kind: 'webauthn-prf'
  readonly credentialId: string
  readonly prfOutput: string
}

export type UnlockFactor = PassphraseUnlockFactor | RecoveryCodeUnlockFactor | PrfUnlockFactor

/** Convenience constructors; the literal objects are equally valid. */
export function passphraseFactor(passphrase: string): PassphraseUnlockFactor {
  return { kind: 'passphrase', passphrase }
}

export function recoveryCodeFactor(code: string): RecoveryCodeUnlockFactor {
  return { kind: 'recovery-code', code }
}

/** Result of enrolling a provider: the slot to persist and any one-time secret to show the user. */
export interface CreatedKeySlot {
  readonly slot: VaultKeySlot
  /** A newly generated secret (the rendered recovery code), or `null` when none was created. */
  readonly revealedSecret: string | null
}

export interface KeyProvider {
  /** Slot kind written into vault.json; unique per provider. */
  readonly kind: string
  /**
   * False for providers whose slot can only be created with an interactive factor coming from the
   * renderer (WebAuthn PRF): `VaultService.initialize` must not enroll them, their slot is added
   * later by asking the user for that factor. Omitted means "enroll at initialization".
   */
  readonly enrollsAtInitialization?: boolean
  /** True when this provider can use `factor` to unwrap a slot of its kind. */
  supports(factor: UnlockFactor): boolean
  /**
   * Wraps `masterKey` into a new slot.
   *
   * `factor` is supplied for factors the user already knows (a passphrase). When it is `null` the
   * provider creates the factor itself and returns the one-time secret the user must store (the
   * recovery code); `revealedSecret` is `null` when no new secret is generated.
   */
  createSlot(masterKey: Buffer, factor: UnlockFactor | null): Promise<CreatedKeySlot>
  /**
   * Derives the KEK from `factor` and unwraps the MK held by `slot`. Must throw
   * `VaultError('invalid-factor')` when the factor does not authenticate.
   */
  unwrap(slot: VaultKeySlot, factor: UnlockFactor): Promise<Buffer>
}
