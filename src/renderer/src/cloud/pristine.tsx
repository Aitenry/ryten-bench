/**
 * Pristine edition of the renderer cloud seam.
 *
 * The app runs entirely on local data: no account provider, no login route, no account dock, no
 * cloud locale bundle, no platform catalog. The shell still needs a plugin hub / detail page, which
 * are the local-only pages under `pages/local/**` (install from a local package, workshop,
 * per-plugin settings, enable/disable, uninstall).
 */
/* eslint-disable react-refresh/only-export-components -- Edition seam module: it exports the
   bootstrap-time route table / navigation capabilities together with the components; it is
   loaded once by App/MainRoutes and is not a hot-reload boundary. */
import React from 'react'
import LocalPluginDetail from '@renderer/pages/local/PluginDetail'
import LocalPluginRepository from '@renderer/pages/local/PluginRepository'
import type { CloudRoute, CloudUiSeam, PluginDetailPageProps, PluginHubPageProps } from './contract'

/** No cloud services: the provider is a pass-through. */
export const CloudProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <>{children}</>
)

/** No cloud-only routes (in particular no `/login`). */
export const cloudRoutes: readonly CloudRoute[] = []

/**
 * There is no account in this edition, so the account dock renders nothing. The shell's local
 * parts of the dock (notifications / settings / appearance) are unaffected.
 */
export const CloudAccountDock: React.FC = () => null

/** No cloud strings are registered in this edition. */
export const cloudI18n: undefined = undefined

/** `/plugins/:section`: local plugin manager (Installed | Workshop, no platform catalog). */
export const CloudPluginRepository: React.FC<PluginHubPageProps> = LocalPluginRepository

/** `/plugins/:section/:pluginId`: local plugin details (no hub versions/publish). */
export const CloudPluginDetail: React.FC<PluginDetailPageProps> = LocalPluginDetail

/** Contract check: a missing or wrongly typed export fails `pnpm typecheck`. */
export const cloudUiSeam: CloudUiSeam = {
  CloudProvider,
  cloudRoutes,
  CloudAccountDock,
  cloudI18n,
  /**
   * No platform catalog: the plugin hub navigation model omits Discover and the router never
   * imports its view.
   */
  pluginHubCapabilities: { discover: false },
  CloudPluginRepository,
  CloudPluginDetail
}
