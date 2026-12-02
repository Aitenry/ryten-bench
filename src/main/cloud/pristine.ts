/**
 * Pristine edition of the main-process cloud seam.
 *
 * The app runs entirely on local data: there is no account, no plugin hub and no cloud transport.
 * Everything here is deliberately a no-op/empty value so the bundle contains no Lattice module
 * graph; `plugins/context.ts` then reports `ctx.lattice` calls as unavailable instead of silently
 * doing nothing.
 */
import type { StructuredToolInterface } from '../ai/tools'
import type { ToolInfo } from '../plugins/tool-contract'
import type { CloudMainSeam } from './contract'

/** Nothing to prepare: the userData root is the only local data space. */
export function initCloudRuntime(): boolean {
  return true
}

/** No cloud IPC channels are registered in this edition. */
export function installCloud(): void {}

export function isCloudSignedIn(): boolean {
  return false
}

/** No account data space is ever switched in a pristine build. */
export function isProfileSwitchInProgress(): boolean {
  return false
}

/** The single local data space always matches: uninstall/install is never blocked by a switch. */
export function profileMatchesSession(): boolean {
  return true
}

export const cloudToolBuilders: Record<string, () => StructuredToolInterface> = {}
export const cloudToolInfos: ToolInfo[] = []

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
