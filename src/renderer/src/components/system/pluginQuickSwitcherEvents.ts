/**
 * Tiny event bridge for the **plugin quick switcher**.
 *
 * Why not React state: the switcher owns its open state and is mounted deep in the shell, while the
 * entry point lives in the sidebar "More" menu. A window event keeps them decoupled (no context
 * provider, no prop drilling) and it is only used for "open", never for data.
 */

export const PLUGIN_QUICK_SWITCHER_OPEN_EVENT = 'plugin-quick-switcher:open'

/** Ask the mounted switcher to open (no-op when it is not mounted, e.g. the login layout) */
export function openPluginQuickSwitcher(): void {
  window.dispatchEvent(new CustomEvent(PLUGIN_QUICK_SWITCHER_OPEN_EVENT))
}
