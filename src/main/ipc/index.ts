import { registerMiscIpc } from './misc'
import { registerLockIpc } from './lock'
import { registerSettingsIpc } from './settings'
import { registerProviderIpc } from './provider'
import { registerDialogIpc } from './dialog'
import { registerPluginsIpc } from './plugins'
import { registerUpdateIpc } from './update'
import { registerPluginInboxIpc } from './inbox'
import { installCloud } from '@cloud'

/**
 * core (shell) IPC: window misc / system settings / lock screen / model providers / dialogs /
 * plugin management / system updates. The connected edition additionally registers the Lattice
 * plugin center (login, catalog, upload, download-install, data sync) through `installCloud()`,
 * which is provided by the `@cloud` seam (`src/main/cloud/connected.ts`).
 *
 * Ownership boundary:
 * - **only** shell capabilities live here;
 * - system feature channels (AI assistant `harness:*` / knowledge base `notes:*`) are in
 *   `src/main/ipc/harness/**` and `src/main/ipc/notes/**`, registered at startup by
 *   `src/main/system/` — they are part of core, not plugins;
 * - third-party plugin channels go through the plugin's own `main/index.ts` `install(ctx)` +
 *   `ctx.registerIpc`, registered and removed by the plugin host according to enabled state.
 *
 * Ownership change log:
 * - `workspace-*` (9 channels) moved into the AI assistant together with
 *   harness/harness-topic/mnemon;
 * - `agent-*` / `main-agent-*` moved from `provider.ts` into `ipc/harness/agent.ts`, leaving
 *   only the model provider's own channels here.
 */
export function registerCoreIpc(): void {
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
  // Edition-specific shell capabilities (connected: plugin center / account / cloud sync IPC;
  // pristine: no-op). Kept behind the `@cloud` seam so the pristine bundle contains none of it.
  installCloud()
}
