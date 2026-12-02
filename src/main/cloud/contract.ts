/**
 * Main-process cloud seam.
 *
 * `electron.vite.config.ts` aliases `@cloud` to exactly one implementation:
 *
 * - `connected.ts` — the historical Lattice build (account, plugin hub, cloud transport);
 * - `pristine.ts` — no-op stubs, so the bundled main process contains no Lattice module graph.
 *
 * Both modules export the same values and are checked against this interface, so adding a cloud
 * capability without a pristine counterpart is a compile error.
 */
import type { StructuredToolInterface } from '../ai/tools'
import type { ToolInfo } from '../plugins/tool-contract'

export interface CloudMainSeam {
  /**
   * Early startup (after `app.whenReady`, before the database and plugins): prepare the
   * account-level data space and inject plugin-facing cloud capabilities.
   *
   * Returns `false` when the app has exited (connected edition only, e.g. an unrecoverable data
   * space error) — the caller stops the startup flow.
   */
  initCloudRuntime(): boolean

  /** Register cloud IPC channels and start the cloud services (called from `registerCoreIpc`). */
  installCloud(): void

  /** True when a Lattice session exists. Always `false` in a pristine build. */
  isCloudSignedIn(): boolean

  /** Guard for plugin management: an account data space switch is in progress. */
  isProfileSwitchInProgress(): boolean

  /** Guard for plugin management: the active data space matches the signed-in identity. */
  profileMatchesSession(): boolean

  /** Extra harness tools contributed by the cloud edition (empty in a pristine build). */
  readonly cloudToolBuilders: Record<string, () => StructuredToolInterface>

  /** Display metadata of `cloudToolBuilders` (empty in a pristine build). */
  readonly cloudToolInfos: ToolInfo[]
}
