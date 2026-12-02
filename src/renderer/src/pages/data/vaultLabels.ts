/**
 * Labels shared by the overview and the vault page.
 *
 * Kept out of `datasetLabels.ts` because these describe the vault, not the dataset registry; a
 * total map for `VaultState` makes a new state a compile error until it can be rendered.
 */
import type { ProfileVaultMode, VaultState } from '@shared/data-platform/api'

const VAULT_STATE_KEYS: Record<VaultState, string> = {
  uninitialized: 'data.vault.stateUninitialized',
  locked: 'data.vault.stateLocked',
  unlocked: 'data.vault.stateUnlocked'
}

/** i18n key of a vault state. */
export function vaultStateKey(state: VaultState): string {
  return VAULT_STATE_KEYS[state]
}

const PROFILE_MODE_KEYS: Record<ProfileVaultMode, string> = {
  plaintext: 'data.vault.profileModePlaintext',
  sealed: 'data.vault.profileModeSealed',
  sealing: 'data.vault.profileModeSealing',
  unsealing: 'data.vault.profileModeUnsealing',
  error: 'data.vault.profileModeError'
}

/** i18n key of the at-rest profile mode. */
export function profileModeKey(mode: ProfileVaultMode): string {
  return PROFILE_MODE_KEYS[mode]
}

const SLOT_KIND_KEYS: Record<string, string> = {
  passphrase: 'data.vault.slotPassphrase',
  'recovery-code': 'data.vault.slotRecoveryCode',
  'webauthn-prf': 'data.vault.slotWebauthnPrf'
}

/** i18n key of an enrolled key-slot kind, or `null` for a kind this build does not know. */
export function slotKindKey(kind: string): string | null {
  return SLOT_KIND_KEYS[kind] ?? null
}
