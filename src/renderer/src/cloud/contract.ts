/**
 * Renderer cloud seam contract.
 *
 * `electron.vite.config.ts` aliases `@cloud-ui` to exactly one implementation:
 *
 * - `connected.tsx` — the historical Lattice shell: account provider/dock, `/login` route and the
 *   platform-backed plugin hub (Installed + Discover + Workshop) and plugin detail pages;
 * - `pristine.tsx` — local-only shell: a pass-through provider, no cloud routes, a non-account
 *   dock, no cloud i18n bundle and the local plugin pages.
 *
 * Both modules export the same values and are checked against this interface, so the editions
 * cannot drift apart silently.
 */
import type React from 'react'
import type {
  PluginNavCapabilities,
  PluginSectionDefinition,
  PluginSectionId
} from '../navigation/pluginNav'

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

/**
 * Props of the hub page (levels 1-2).
 *
 * The router owns the section list: it resolves the edition capabilities once
 * (`pluginHubCapabilities`) and passes the sections this edition exposes, so the page itself never
 * checks the edition and a pristine build never receives the Discover section.
 */
export interface PluginHubPageProps {
  /** Active L2 section, already validated by the router against `sections`. */
  readonly section: PluginSectionId
  /** L2 sections exposed by this edition, in rail order. */
  readonly sections: readonly PluginSectionDefinition[]
}

/** Props of the plugin detail page (level 3 below a section). */
export interface PluginDetailPageProps {
  /** L2 section the detail belongs to; drives the back link and the return address. */
  readonly section: PluginSectionId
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

  /**
   * Capabilities this edition contributes to the shared plugin navigation model
   * (`navigation/pluginNav.ts`). A pristine build sets `discover: false`, so the platform catalog
   * section is not routed or rendered and its view module is never imported.
   */
  readonly pluginHubCapabilities: PluginNavCapabilities

  /** `/plugins/:section`: hub page with the L2 rail (connected: Installed/Discover/Workshop, pristine: Installed/Workshop). */
  CloudPluginRepository: React.FC<PluginHubPageProps>

  /** `/plugins/:section/:pluginId`: platform-backed detail (connected) or the local detail page (pristine). */
  CloudPluginDetail: React.FC<PluginDetailPageProps>
}
