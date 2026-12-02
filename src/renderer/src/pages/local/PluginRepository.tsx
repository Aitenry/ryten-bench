/**
 * Plugin hub page of the **pristine edition** (`/plugins/:section`).
 *
 * Same three-level navigation as the connected edition, minus the platform-backed Discover section:
 * L1 "Plugins" is the system sidebar entry, L2 is the section rail (Installed | Workshop), L3 is the
 * active section (or the plugin detail page on `/plugins/installed/:pluginId`).
 *
 * The route layer resolves `pluginHubCapabilities` from `cloud/pristine.tsx` and only passes the
 * two available sections, so this page never imports the cloud Discover view. Local install /
 * enable-disable / per-plugin settings live in the shared InstalledView; the detail page owns
 * uninstall.
 */
import React from 'react'
import PluginHubPage from '@renderer/pages/plugins/PluginHubPage'
import InstalledView from '@renderer/pages/plugins/InstalledView'
import WorkshopView from '@renderer/pages/plugins/WorkshopView'
import { pluginSectionById } from '@renderer/navigation/pluginNav'
import type { PluginHubPageProps } from '../../cloud/contract'

const LocalPluginRepository: React.FC<PluginHubPageProps> = ({ section, sections }) => {
  const active = pluginSectionById(section) ?? sections[0]

  return (
    <PluginHubPage section={active} sections={sections}>
      {active.id === 'workshop' ? (
        <WorkshopView section={active} />
      ) : (
        <InstalledView section={active} />
      )}
    </PluginHubPage>
  )
}

export default LocalPluginRepository
