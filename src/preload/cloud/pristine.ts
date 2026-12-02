/**
 * Pristine edition of the preload cloud seam.
 *
 * There is no account and no plugin hub, so the seam contributes nothing to `window.api` (in
 * particular `window.api.lattice` does not exist). Keeping this a separate module is what lets the
 * bundle drop both the IPC channel constants and the DTO import graph of the connected
 * implementation.
 */
import type { CloudPreloadContribution } from './contract'

/** No cloud bridge in a pristine build. */
export function createCloudPreloadApi(): CloudPreloadContribution {
  return {}
}
