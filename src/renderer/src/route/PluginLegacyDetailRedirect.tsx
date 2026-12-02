/**
 * Legacy plugin detail URL redirect: `/plugins/:pluginId` → `/plugins/installed/:pluginId`.
 *
 * Before the plugin hub adopted the three-level navigation its detail pages lived directly under
 * `/plugins/:pluginId`; those links still exist (conversations, docs, the remembered login return
 * address), so they redirect to the detail route below the Installed section.
 */
import React from 'react'
import { Navigate, useParams } from 'react-router-dom'
import { legacyPluginDetailPath } from '@renderer/navigation/pluginNav'

const PluginLegacyDetailRedirect: React.FC = () => {
  const { pluginId } = useParams<{ pluginId: string }>()
  return <Navigate to={legacyPluginDetailPath(pluginId ?? '')} replace />
}

export default PluginLegacyDetailRedirect
