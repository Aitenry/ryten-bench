/**
 * Unlock factor planning shared by every surface that can unlock the vault.
 *
 * The app lock screen and the vault are one gate (user decision), and the lock screen is now
 * implemented entirely by the vault: locking seals the local profile, drops the in-memory master
 * key, and every unlock surface presents the same vault factors — fingerprint (when enrolled), the
 * passphrase ("enter the passphrase set at initialization") and, below it, the recovery code for a
 * forgotten passphrase. The legacy 6-digit app passcode has been removed.
 *
 * `resolveUnlockPlan()` is the single pure decision used by the lock screen, the startup splash and
 * the Vault settings page, so the three cannot drift; the same `UnlockPanel` renders the result.
 *
 * The module has no React dependency and only imports the dependency-free WebAuthn helper, so
 * plain Node tests can import it.
 */
import { shouldOfferPrf } from '../../vault/webauthn-prf.ts'

/** One way of proving the user may enter. */
export type UnlockFactorKind = 'passphrase' | 'recovery-code' | 'fingerprint'

/** Structural copy of the public vault state needed for planning (keeps this module import-free). */
export interface VaultUnlockStatusLike {
  readonly state: 'uninitialized' | 'locked' | 'unlocked'
  readonly prf: {
    readonly enrolled: boolean
    readonly credentialId: string | null
  }
}

export interface UnlockPlanInput {
  /** `null` while the status read is still pending or failed: only the fallback factors remain. */
  readonly vaultStatus: VaultUnlockStatusLike | null | undefined
  /** Renderer WebAuthn probe: `null` while pending, so the fingerprint action stays hidden. */
  readonly prfAvailable: boolean | null | undefined
}

export interface UnlockPlan {
  /** Presentable factors in display order; `passphrase` is the fallback when fingerprint is absent. */
  readonly factors: readonly UnlockFactorKind[]
  /** Enrolled PRF credential id when the fingerprint action may be offered, otherwise `null`. */
  readonly prfCredentialId: string | null
}

/** Fingerprint is offered only for a capable client with an enrolled, populated PRF slot. */
function offeredPrfCredentialId(
  status: VaultUnlockStatusLike | null | undefined,
  available: boolean | null | undefined
): string | null {
  if (!shouldOfferPrf(status, available === true)) return null
  const credentialId = status?.prf.credentialId
  return typeof credentialId === 'string' && credentialId.length > 0 ? credentialId : null
}

/**
 * Resolves the factors an unlock surface presents.
 *
 * Fingerprint first (when enrolled and supported), then the passphrase, with the recovery code as
 * the last resort. The passphrase and recovery code are always present: without them a locked vault
 * (or a profile whose status read failed) could never be opened.
 */
export function resolveUnlockPlan(input: UnlockPlanInput): UnlockPlan {
  const credentialId = offeredPrfCredentialId(input.vaultStatus, input.prfAvailable)
  const factors: UnlockFactorKind[] = []
  if (credentialId) factors.push('fingerprint')
  factors.push('passphrase', 'recovery-code')
  return { factors, prfCredentialId: credentialId }
}

/** Stable i18n key for a `data-platform:vault-unlock` failure code (English diagnostics stay logs). */
export function vaultUnlockFailureKey(code: string | null | undefined): string {
  switch (code) {
    case 'invalid-factor':
      return 'shell.unlock.vaultInvalidFactor'
    case 'vault-missing-slot':
      return 'data.errors.vaultMissingSlot'
    case 'vault-locked':
      return 'data.errors.vaultLocked'
    case 'vault-invalid':
      return 'data.errors.vaultInvalid'
    case 'vault-uninitialized':
      return 'data.errors.vaultUninitialized'
    case 'invalid-argument':
      return 'data.errors.invalidArgument'
    case 'io-error':
      return 'data.errors.ioError'
    default:
      return 'data.errors.internal'
  }
}

/** Translated copy of the renderer WebAuthn (PRF) failure codes. */
const PRF_ERROR_KEYS: Record<string, string> = {
  cancelled: 'data.vault.prfCancelled',
  unsupported: 'data.vault.prfUnsupported',
  'insecure-context': 'data.vault.prfInsecureContext',
  'already-registered': 'data.vault.prfAlreadyRegistered',
  unavailable: 'data.vault.prfUnavailable',
  unknown: 'data.vault.prfFailed'
}

/** i18n key of a `PrfErrorCode`; an unknown code falls back to the generic failure copy. */
export function prfErrorKey(code: string | null | undefined): string {
  if (code && PRF_ERROR_KEYS[code]) return PRF_ERROR_KEYS[code]
  return 'data.vault.prfFailed'
}
