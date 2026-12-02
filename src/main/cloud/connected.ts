/**
 * Connected edition of the main-process cloud seam: the historical Lattice build.
 *
 * This is the only main-process module allowed to import `src/main/lattice/**` (or the account
 * data-space / plugin-center IPC modules). Selecting the edition through the `@cloud` alias means a
 * pristine build never traverses any of it.
 */
import type { StructuredToolInterface } from '../ai/tools'
import { installDataPlatformSync } from './data-platform-sync'
import { registerLatticeIpc } from '../ipc/lattice'
import { hasLatticeSession } from '../lattice/session'
import { pluginLatticeCapability } from '../lattice/plugin-api'
import { setPluginLatticeCapability } from '../plugins/lattice-capability'
import type { ToolInfo } from '../plugins/tool-contract'
import {
  initAccountProfile,
  isProfileSwitchInProgress,
  profileMatchesSession
} from '../profiles/runtime'
import { latticeToolBuilders, latticeToolInfos } from '../tools/harness/lattice'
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
  // Data-platform cloud sync: only meaningful in a signed-in account and only when the account
  // server advertises `/v1/data`. Idempotent, never throws at startup (a missing server endpoint
  // simply leaves local features working).
  installDataPlatformSync()
}

export function isCloudSignedIn(): boolean {
  return hasLatticeSession()
}

export { isProfileSwitchInProgress, profileMatchesSession }

export const cloudToolBuilders: Record<string, () => StructuredToolInterface> = latticeToolBuilders
export const cloudToolInfos: ToolInfo[] = latticeToolInfos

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
