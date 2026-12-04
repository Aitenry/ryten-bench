/**
 * Pristine edition of the renderer cloud seam.
 *
 * The app runs entirely on local data: no account provider, no login route, no account dock, no
 * cloud locale bundle. The shell still needs a plugin repository / detail page, which are the
 * local-only pages under `pages/local/**` (install from a local package, workshop, per-plugin
 * settings, enable/disable, uninstall).
 */
import React from 'react'
import LocalPluginDetail from '@renderer/pages/local/PluginDetail'
import LocalPluginRepository from '@renderer/pages/local/PluginRepository'
import ActivityDock from '@renderer/components/system/shell/activity/ActivityDock'
import type { CloudRoute, CloudUiSeam } from './contract'

/** No cloud services: the provider is a pass-through. */
export const CloudProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <>{children}</>
)

/** No cloud-only routes (in particular no `/login`). */
export const cloudRoutes: readonly CloudRoute[] = []

/**
 * There is no account in this edition, so the slot carries the shell activity feed instead:
 * running work (chat / plugin / evolution / indexer) with the local vault as the idle fallback.
 * The dock's notifications / settings / appearance buttons are unaffected.
 */
export const CloudAccountDock: React.FC = ActivityDock

/** No cloud strings are registered in this edition. */
export const cloudI18n: undefined = undefined

/** `/plugins`: local plugin manager (no platform catalog). */
export const CloudPluginRepository: React.FC = LocalPluginRepository

/** `/plugins/:pluginId`: local plugin details (no hub versions/publish). */
export const CloudPluginDetail: React.FC = LocalPluginDetail

/** Contract check: a missing or wrongly typed export fails `pnpm typecheck`. */
export const cloudUiSeam: CloudUiSeam = {
  CloudProvider,
  cloudRoutes,
  CloudAccountDock,
  cloudI18n,
  CloudPluginRepository,
  CloudPluginDetail
}
