/**
 * Renderer cloud seam contract.
 *
 * `electron.vite.config.ts` aliases `@cloud-ui` to exactly one implementation:
 *
 * - `connected.tsx` — the historical Lattice shell: account provider/dock, `/login` route and the
 *   platform-backed plugin repository/detail pages;
 * - `pristine.tsx` — local-only shell: a pass-through provider, no cloud routes, a non-account
 *   dock, no cloud i18n bundle and the local plugin pages.
 *
 * Both modules export the same values and are checked against this interface, so the editions
 * cannot drift apart silently.
 */
import type React from 'react'

/** One route descriptor rendered by `route/MainRoutes.tsx` (cloud edition only). */
export interface CloudRoute {
  path: string
  element: React.ReactNode
}

/**
 * Locale bundles contributed by the cloud edition (login/account/hub/sync strings).
 * Registered by `App.tsx` before the first render; absent in a pristine build.
 */
export interface CloudI18nResources {
  'zh-CN': Record<string, unknown>
  'en-US': Record<string, unknown>
}

export interface CloudUiSeam {
  /** Provider wrapping the whole shell (connected: `LatticeProvider`). */
  CloudProvider: React.FC<{ children: React.ReactNode }>

  /** Cloud-only routes (`/login`); empty in a pristine build. */
  readonly cloudRoutes: readonly CloudRoute[]

  /** Sidebar account area (connected) or a small local-mode marker (pristine). */
  CloudAccountDock: React.FC

  /** Locale bundles for the cloud strings; absent in a pristine build. */
  readonly cloudI18n?: CloudI18nResources

  /** `/plugins`: platform-backed repository (connected) or the local plugin manager (pristine). */
  CloudPluginRepository: React.FC

  /** `/plugins/:pluginId`: platform-backed detail (connected) or the local detail page (pristine). */
  CloudPluginDetail: React.FC
}
