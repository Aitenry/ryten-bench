/**
 * Connected edition of the main-process cloud seam: the historical Lattice build.
 *
 * This is the only main-process module allowed to import `src/main/lattice/**` (or the account
 * data-space / plugin-center IPC modules). Selecting the edition through the `@cloud` alias means a
 * pristine build never traverses any of it.
 */
import { installDataPlatformSync } from './data-platform-sync'
import { installBackupRegistration } from './backup-registration'
import { installPluginStateMigration } from './plugin-state-migration'
import { installVaultEscrow } from './vault-escrow'
import { registerLatticeIpc } from '../ipc/lattice'
import { hasLatticeSession } from '../lattice/session'
import { pluginLatticeCapability } from '../lattice/plugin-api'
import { setPluginLatticeCapability } from '../plugins/lattice-capability'
import {
  initAccountProfile,
  isProfileSwitchInProgress,
  profileMatchesSession
} from '../profiles/runtime'
import { cloudToolBuilders, cloudToolInfos } from './tools-connected'
import type { CloudMainSeam } from './contract'

/**
 * Early startup: install the plugin-facing capability first (plugins may be loaded right after
 * this) and prepare the account-level local data space.
 */
export function initCloudRuntime(): boolean {
  setPluginLatticeCapability(pluginLatticeCapability)
  return initAccountProfile()
}

/** Register the plugin-center / account IPC channels and start the cloud services. */
export function installCloud(): void {
  registerLatticeIpc()
  // Account-side vault key escrow first: the sync loop's password-less data-key bootstrap asks the
  // escrow status channel whether this account already owns a key, so the transport provider must be
  // registered before the loop can start on a restored session.
  installVaultEscrow()
  // Data-platform cloud sync: only meaningful in a signed-in account and only when the account
  // server advertises `/v1/data`. Idempotent, never throws at startup (a missing server endpoint
  // simply leaves local features working).
  installDataPlatformSync()
  // One-shot import of the retired hub plugin-data sync into the `plugins.state` dataset (connected
  // only: it reads the legacy `lattice-sync.json`). Best effort and idempotent; see the module.
  installPluginStateMigration()
  // Account-side backup registration: registers the lazy Lattice transport that publishes each
  // backup's metadata (sizes/counts/dataset ids) so the platform console can list it. Not installed
  // in a pristine build, where every backup stays local-only.
  installBackupRegistration()
}

export function isCloudSignedIn(): boolean {
  return hasLatticeSession()
}

export { isProfileSwitchInProgress, profileMatchesSession }

export { cloudToolBuilders, cloudToolInfos }

/** Contract check: a missing or wrongly typed export fails `pnpm typecheck`. */
export const cloudMainSeam: CloudMainSeam = {
  initCloudRuntime,
  installCloud,
  isCloudSignedIn,
  isProfileSwitchInProgress,
  profileMatchesSession,
  cloudToolBuilders,
  cloudToolInfos
}
