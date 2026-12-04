import { registerMiscIpc } from './misc'
import { registerLockIpc } from './lock'
import { registerSettingsIpc } from './settings'
import { registerProviderIpc } from './provider'
import { registerDialogIpc } from './dialog'
import { registerPluginsIpc } from './plugins'
import { registerUpdateIpc } from './update'
import { registerPluginInboxIpc } from './inbox'
import { registerDataPlatformIpc } from './data-platform'
import { registerActivityIpc } from '../activity/bridge'
import { installDeviceKeyCustody } from '../data-platform/vault/device-key-runtime'
import { installCloud } from '@cloud'

/**
 * core (shell) IPC: window misc / system settings / lock screen / model providers / dialogs /
 * plugin management / system updates / data platform. The connected edition additionally registers
 * the Lattice plugin center (login, catalog, upload, download-install, install-record sync) through
 * `installCloud()`, which is provided by the `@cloud` seam (`src/main/cloud/connected.ts`).
 *
 * Ownership boundary:
 * - **only** shell capabilities live here;
 * - system feature channels (AI assistant `harness:*` / knowledge base `notes:*`) are in
 *   `src/main/ipc/harness/**` and `src/main/ipc/notes/**`, registered at startup by
 *   `src/main/system/` — they are part of core, not plugins;
 * - third-party plugin channels go through the plugin's own `main/index.ts` `install(ctx)` +
 *   `ctx.registerIpc`, registered and removed by the plugin host according to enabled state.
 *
 * The data-platform channels (`data-platform:*`) are edition-independent: the vault, local backups
 * and the sync scope/status surface exist in both editions; only the cloud transport behind them
 * belongs to the connected edition.
 *
 * Ownership change log:
 * - `workspace-*` (9 channels) moved into the AI assistant together with
 *   harness/harness-topic/mnemon;
 * - `agent-*` / `main-agent-*` moved from `provider.ts` into `ipc/harness/agent.ts`, leaving
 *   only the model provider's own channels here.
 */
export function registerCoreIpc(): void {
  // Install the OS-keystore custody before anything can construct the vault service: the data key
  // must be restorable at startup even for a profile that never created a passphrase vault.
  installDeviceKeyCustody()
  registerMiscIpc()
  registerLockIpc()
  registerSettingsIpc()
  registerDialogIpc()
  registerProviderIpc()
  registerPluginsIpc()
  // Plugin message center (in-app inbox): shell reads/updates the rows plugins pushed
  registerPluginInboxIpc()
  // App updates: snapshot / check / download / restart. The source (GitHub now, Lattice later) is
  // resolved in the main-process service, never by the renderer.
  registerUpdateIpc()
  // Data platform: vault lifecycle, local backups and the per-dataset sync scope. Local-only by
  // design; the connected cloud transport is a separate concern behind the `@cloud` seam.
  registerDataPlatformIpc()
  // Shell activity feed: the renderer subscribes and receives pushed snapshots of running work.
  registerActivityIpc()
  // Edition-specific shell capabilities (connected: plugin center / account / cloud sync IPC;
  // pristine: no-op). Kept behind the `@cloud` seam so the pristine bundle contains none of it.
  installCloud()
}
