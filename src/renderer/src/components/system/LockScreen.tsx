import React, { useCallback, useLayoutEffect, useMemo } from 'react'
import { useTranslation } from '@renderer/i18n'
import type { VaultUnlockFactor } from '@shared/data-platform/api'
import UnlockPanel, { type UnlockPanelFailure } from './UnlockPanel'
import { resolveUnlockPlan, vaultUnlockFailureKey } from './unlock-plan'
import { unlockScreenWithVault } from './lock-screen-state'
import { useUnlockContext } from './useUnlockContext'

/**
 * Lock screen UI (full-window frosted layer) and the merged lock/vault gate.
 *
 * The user decision behind this component: the app lock screen and the vault are one thing. The
 * lock screen is implemented by the vault — locking seals the local profile and drops the vault
 * master key, and this screen asks for the vault factors (fingerprint / passphrase / recovery code)
 * through the shared `UnlockPanel`. The old 6-digit passcode content has been removed.
 *
 * Design rationale inherited from the previous lock screen (user, 2026-11-24: "this feature is
 * useless and cannot protect user data; the popup window is not blurry enough"):
 * - the content underneath gets `filter: blur(64px)` directly (**not** the lock layer's
 *   backdrop-filter: without a GPU / on remote desktop / with software compositing it is silently
 *   ignored, leaving only a translucent overlay and still-readable content), plus a radial
 *   darkening in the theme color;
 * - the card is a translucent frosted surface (the 18px backdrop-filter is only a bonus; it does
 *   not carry privacy);
 * - all interaction (verification, failure reason) happens inside the card and no longer relies on
 *   antd message (message's z-index is below this layer, so in the old implementation the
 *   wrong-password hint was actually covered).
 *
 * The security boundary is not this DOM layer (content in the DOM can always be read with
 * devtools): the main process holds `locked`, verification runs in the vault service, screenshots
 * are blocked while locked, and refresh/DevTools are intercepted (see `src/main/lock/service.ts`).
 */
const LockScreen: React.FC = () => {
  const { t } = useTranslation()
  const { vaultStatus, prfAvailable } = useUnlockContext(true)

  const plan = useMemo(
    () => resolveUnlockPlan({ vaultStatus, prfAvailable }),
    [vaultStatus, prfAvailable]
  )

  /**
   * While locked, make the whole app root inert and apply the gaussian blur directly to the root.
   *
   * Why not rely only on the lock layer's own `backdrop-filter` (reproduced on a real device):
   * without a GPU / on remote desktop / with software compositing Chromium silently ignores
   * backdrop-filter, leaving only a translucent overlay and still-readable content.
   * `filter: blur(64px)` is a regular filter that does not depend on compositor capabilities and
   * truly blurs the DOM text into color blocks.
   *
   * Also hide the direct children of body other than #root (antd Modal / message / tooltip portals):
   * they are not inside #root, are not reached by the filter above, and a "clear floating layer"
   * must not be left under the frosted layer while locked. The shared unlock panel portals itself
   * to body too and is excluded by the `.lock-screen-overlay` selector.
   *
   * Uses a layout effect: the blur is in effect before the browser paints, so the first frame of
   * the lock layer never shows clear content.
   */
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    document.body.classList.add('lock-screen-active')
    if (root) {
      root.setAttribute('inert', '')
      root.setAttribute('aria-hidden', 'true')
      root.classList.add('app-root--locked')
    }
    return () => {
      document.body.classList.remove('lock-screen-active')
      if (!root) return
      root.removeAttribute('inert')
      root.removeAttribute('aria-hidden')
      root.classList.remove('app-root--locked')
    }
  }, [])

  /**
   * A vault factor: unlock the vault (which also opens the sealed profile in the main process),
   * then let the main process release the screen. The PRF output is produced by the shared panel
   * from the click's user gesture and is never stored here.
   */
  const handleVaultUnlock = useCallback(
    async (factor: VaultUnlockFactor): Promise<UnlockPanelFailure | null> => {
      try {
        const result = await window.api.dataPlatform.unlockVault({ factor })
        if (!result.ok) {
          return { message: t(vaultUnlockFailureKey(result.code) as never) }
        }
        const released = await unlockScreenWithVault()
        if (!released.ok) {
          // While the deferred seal is still closing the profile the release is refused; the panel
          // stays up and a retry after the transition becomes a real vault unlock.
          if (released.reason === 'busy') {
            return { message: t('shell.unlock.vaultSealBusy') }
          }
          return { message: t('shell.unlock.vaultScreenUnavailable') }
        }
        return null
      } catch (error) {
        console.error('[lock-screen] Vault unlock failed:', error)
        return { message: t('data.errors.internal') }
      }
    },
    [t]
  )

  return (
    <UnlockPanel variant="overlay" emblem="logo" plan={plan} onVaultUnlock={handleVaultUnlock} />
  )
}

export default LockScreen
