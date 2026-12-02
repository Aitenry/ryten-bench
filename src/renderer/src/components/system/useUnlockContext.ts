/**
 * Shared reader for the data every unlock surface needs.
 *
 * The lock screen, the startup splash gate and the Vault settings page all need the public vault
 * state (enrollment is readable while locked) and the renderer-side WebAuthn capability. Keeping
 * the reads here means the three surfaces make the same decision from the same inputs (see
 * `unlock-plan.ts`) instead of each polling on their own.
 */
import { useCallback, useEffect, useState } from 'react'
import type { VaultStatusDto } from '@shared/data-platform/api'
import { isPrfAvailable } from '@renderer/vault/webauthn-prf'

export interface UnlockContextState {
  /** Public vault state; `null` until the first read resolves (or when it fails). */
  readonly vaultStatus: VaultStatusDto | null
  /** Renderer PRF probe result; `null` while the probe is still pending. */
  readonly prfAvailable: boolean | null
  /** Re-read the vault snapshot (for example after a vault unlock). */
  reload: () => void
}

/**
 * Reads the unlock context. When `enabled` is false the status read is skipped (the startup splash
 * only needs it once its vault gate appears); the capability probe still runs once so the
 * fingerprint action is ready as soon as the gate shows.
 */
export function useUnlockContext(enabled = true): UnlockContextState {
  const [vaultStatus, setVaultStatus] = useState<VaultStatusDto | null>(null)
  const [prfAvailable, setPrfAvailable] = useState<boolean | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const reload = useCallback((): void => {
    setReloadToken((token) => token + 1)
  }, [])

  useEffect(() => {
    let disposed = false
    void isPrfAvailable()
      .then((available) => {
        if (!disposed) setPrfAvailable(available)
      })
      .catch(() => {
        if (!disposed) setPrfAvailable(false)
      })
    return (): void => {
      disposed = true
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    // A failed read keeps the previous value (initially `null`): the planner then simply offers
    // the fallback factors (passphrase / recovery), so a broken data-platform channel never locks
    // the screen with no input.
    void window.api.dataPlatform
      .getVaultStatus()
      .then((vault) => {
        if (!disposed && vault.ok) setVaultStatus(vault.data)
      })
      .catch(() => {
        // Main process unavailable: keep the fallback factors.
      })
    return (): void => {
      disposed = true
    }
  }, [enabled, reloadToken])

  return { vaultStatus, prfAvailable, reload }
}
