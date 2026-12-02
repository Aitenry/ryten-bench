/**
 * Connected edition of the renderer cloud seam: the historical Lattice shell.
 *
 * It contributes the Lattice context provider, the `/login` route, the account dock, the cloud
 * locale bundles and the platform-backed plugin pages. Selecting the edition through the
 * `@cloud-ui` alias means a pristine build never traverses any of these modules — so
 * `LatticeProvider`, the login page and the hub pages are not in its bundle at all.
 */
import React from 'react'
import { LatticeProvider } from '@renderer/lattice/LatticeContext'
import { enUSLattice } from '@renderer/i18n/locales/en-US/lattice'
import { zhCNLattice } from '@renderer/i18n/locales/zh-CN/lattice'
import Login from '@renderer/pages/Login'
import PluginDetail from './pages/PluginDetail'
import PluginRepository from './pages/PluginRepository'
import { CloudAccountDock } from './AccountDock'
import type { CloudI18nResources, CloudRoute, CloudUiSeam } from './contract'
// Lattice-only shell styles (hub cards / sync bar / upload progress): a pristine build never
// imports this file.
import './lattice.css'

export const CloudProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <LatticeProvider>{children}</LatticeProvider>
)

/** Login is a cloud-only standalone route (the shell renders it without the sidebar). */
export const cloudRoutes: readonly CloudRoute[] = [{ path: '/login', element: <Login /> }]

export { CloudAccountDock }

/**
 * Login / account / plugin-hub / sync strings. Registered by `App.tsx` before the first render;
 * a pristine build has no such bundle.
 */
export const cloudI18n: CloudI18nResources = {
  'zh-CN': zhCNLattice,
  'en-US': enUSLattice
}

/** `/plugins`: the platform-backed repository (hub catalog merged with local installs). */
export const CloudPluginRepository: React.FC = PluginRepository

/** `/plugins/:pluginId`: platform detail with install/publish/source actions. */
export const CloudPluginDetail: React.FC = PluginDetail

/** Contract check: a missing or wrongly typed export fails `pnpm typecheck`. */
export const cloudUiSeam: CloudUiSeam = {
  CloudProvider,
  cloudRoutes,
  CloudAccountDock,
  cloudI18n,
  CloudPluginRepository,
  CloudPluginDetail
}
