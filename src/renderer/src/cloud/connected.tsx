/**
 * Connected edition of the renderer cloud seam: the historical Lattice shell.
 *
 * It contributes the Lattice context provider, the `/login` route, the account dock, the cloud
 * locale bundles and the platform-backed plugin pages. Selecting the edition through the
 * `@cloud-ui` alias means a pristine build never traverses any of these modules — so
 * `LatticeProvider`, the login page and the hub pages are not in its bundle at all.
 */
/* eslint-disable react-refresh/only-export-components -- Edition seam module: it exports the
   bootstrap-time route table / locale bundle / navigation capabilities together with the
   components; it is loaded once by App/MainRoutes and is not a hot-reload boundary. */
import React from 'react'
import { LatticeProvider } from '@renderer/lattice/LatticeContext'
import { enUSLattice } from '@renderer/i18n/locales/en-US/lattice'
import { zhCNLattice } from '@renderer/i18n/locales/zh-CN/lattice'
import Login from '@renderer/pages/Login'
import PluginDetail from './pages/PluginDetail'
import PluginRepository from './pages/PluginRepository'
import { CloudAccountDock } from './AccountDock'
import type {
  CloudI18nResources,
  CloudRoute,
  CloudUiSeam,
  PluginDetailPageProps,
  PluginHubPageProps
} from './contract'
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

/** `/plugins/:section`: hub page with the platform catalog (Installed | Discover | Workshop). */
export const CloudPluginRepository: React.FC<PluginHubPageProps> = PluginRepository

/** `/plugins/:section/:pluginId`: platform detail with install/publish/source actions. */
export const CloudPluginDetail: React.FC<PluginDetailPageProps> = PluginDetail

/** Contract check: a missing or wrongly typed export fails `pnpm typecheck`. */
export const cloudUiSeam: CloudUiSeam = {
  CloudProvider,
  cloudRoutes,
  CloudAccountDock,
  cloudI18n,
  /** Platform catalog available: Discover is routed and rendered. */
  pluginHubCapabilities: { discover: true },
  CloudPluginRepository,
  CloudPluginDetail
}
