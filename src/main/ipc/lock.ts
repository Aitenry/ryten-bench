import { ipcMain } from 'electron'
import logger from 'electron-log'
import {
  configureLock,
  getLockScreenSnapshot,
  lockNow,
  startLockScreenWatcher,
  unlockScreenAfterVaultUnlock
} from '../lock/service'
import { LOCK_SCREEN_CHANNELS } from '../../shared/ipc/channels'

/**
 * Lock screen IPC (core).
 *
 * The lock screen is the vault gate: the only unlock channel releases the screen after the renderer
 * unlocked the vault with a vault factor (`data-platform:vault-unlock`). The main process owns the
 * toggle, the auto-lock duration and the current `locked` state; no secret material crosses this
 * boundary.
 */
export function registerLockIpc(): void {
  // The auto-lock watcher starts only once, independent of window recreation
  startLockScreenWatcher()

  ipcMain.handle(LOCK_SCREEN_CHANNELS.state, () => getLockScreenSnapshot())

  /**
   * Synchronous first-frame seed for the renderer.
   *
   * The renderer must know on its very first paint whether the lock screen (the passphrase page) is
   * up: otherwise the startup loading page shows for a moment before the lock layer covers it. The
   * async `lock-screen-state` invoke resolves after that first paint, so preload reads this one
   * synchronously before any page script runs (the same pattern as `plugin-channels-sync`).
   */
  ipcMain.on(LOCK_SCREEN_CHANNELS.stateSync, (event) => {
    event.returnValue = getLockScreenSnapshot()
  })

  /**
   * Manual lock (Esc). When disabled, or when no vault exists to unlock the screen with, returns
   * the current snapshot and does nothing.
   */
  ipcMain.handle(LOCK_SCREEN_CHANNELS.lock, async () => {
    // Seal the local profile before the lock screen is shown (the seal may take a moment for a
    // large database); the renderer only receives the resulting snapshot.
    await lockNow('manual')
    return getLockScreenSnapshot()
  })

  /**
   * Merged lock/vault gate: the renderer calls this after a successful
   * `data-platform:vault-unlock`; the lock service only clears the screen when the vault is unlocked
   * now (a locked vault means no factor has been verified).
   */
  ipcMain.handle(LOCK_SCREEN_CHANNELS.unlockVault, () => {
    try {
      return unlockScreenAfterVaultUnlock()
    } catch (error) {
      logger.error('[LockScreen] Vault unlock handler failed:', error)
      return { ok: false, reason: 'unavailable' as const }
    }
  })

  ipcMain.handle(LOCK_SCREEN_CHANNELS.configure, (_event, patch: unknown) => {
    const input = (patch ?? {}) as { enabled?: unknown; autoLockMinutes?: unknown }
    return configureLock({
      enabled: typeof input.enabled === 'boolean' ? input.enabled : undefined,
      autoLockMinutes: typeof input.autoLockMinutes === 'number' ? input.autoLockMinutes : undefined
    })
  })
}
