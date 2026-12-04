/**
 * Pristine edition of the preload backup seam.
 *
 * The local-only edition ships no backup store and registers no `data-platform:backup:*` handler,
 * so the bridge contributes nothing (and the backup method names never enter the bundle).
 */
import type { PartialBackupPreloadApi } from './contract'

export function createBackupPreloadApi(): PartialBackupPreloadApi {
  return {}
}
