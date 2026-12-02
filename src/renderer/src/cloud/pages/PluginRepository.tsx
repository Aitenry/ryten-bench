/**
 * Connected edition only: plugin hub page (`/plugins/:section`).
 *
 * Lays out the three-level navigation from `navigation/pluginNav.ts`:
 * - L1 "Plugins" sits in the system sidebar (AppShell);
 * - L2 is the section rail rendered by the shared `PluginHubPage` (Installed | Discover | Workshop);
 * - L3 is the active section view, or the plugin detail page on `/plugins/:section/:pluginId`.
 *
 * The route layer resolves the edition capabilities (`pluginHubCapabilities.discover`) and passes
 * the available sections down, so the Discover section and its view only exist in this edition.
 * Local install / enable / disable / settings live in the shared InstalledView; the workshop is its
 * own section; the platform catalog and sync controls are in DiscoverView.
 */
import React from 'react'
import PluginHubPage from '@renderer/pages/plugins/PluginHubPage'
import InstalledView from '@renderer/pages/plugins/InstalledView'
import WorkshopView from '@renderer/pages/plugins/WorkshopView'
import { pluginSectionById } from '@renderer/navigation/pluginNav'
import type { PluginHubPageProps } from '../contract'
import DiscoverView from './DiscoverView'

const PluginRepository: React.FC<PluginHubPageProps> = ({ section, sections }) => {
  const active = pluginSectionById(section) ?? sections[0]

  let content: React.ReactNode
  if (active.id === 'discover') content = <DiscoverView section={active} />
  else if (active.id === 'workshop') content = <WorkshopView section={active} />
  else content = <InstalledView section={active} />

  return (
    <PluginHubPage section={active} sections={sections}>
      {content}
    </PluginHubPage>
  )
}

export default PluginRepository
