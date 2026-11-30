import React from 'react'
import { usePluginProviders } from './PluginHostContext'
import { PluginBoundary } from './PluginBoundary'

/**
 * Plugin `appProvider` layer.
 *
 * Historically this wrapped the whole `AppContent` (shell + routes). A plugin reload therefore
 * replaced the provider component type and React remounted the **entire shell** — measured on
 * 2026-11-30 with the warm-reload probe: `.shell-root` was removed and re-created, the route
 * content flashed a skeleton, i.e. every reinstall flashed the whole page even though the plugin
 * only owns its own surfaces.
 *
 * The shell itself consumes no plugin provider (nav/menus are hardcoded, no shell component uses
 * a provider context), so the provider chain now lives **inside the shell around the route
 * content**: a provider update remounts the current page subtree only, while sidebar/top bar/
 * window background stay mounted. Combined with host-side batching and route preloading, a warm
 * reload no longer flashes the app.
 *
 * Ordering/keys and the per-provider boundary are unchanged: providers are nested by `order`,
 * each inside its own `PluginBoundary` so one broken provider cannot take down the content area.
 */
export const PluginProviders: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const pluginProviders = usePluginProviders()
  const nested = pluginProviders.reduceRight(
    (acc, p) => (
      <PluginBoundary
        key={p.pluginId}
        pluginId={p.pluginId}
        surface="provider"
        quiet
        fallback={acc}
      >
        <p.Provider>{acc}</p.Provider>
      </PluginBoundary>
    ),
    children
  )
  return <>{nested}</>
}
