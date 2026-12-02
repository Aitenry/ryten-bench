/**
 * Legacy `/data/**` deep links.
 *
 * The data platform used to be a top-level area (`/data`, `/data/backups/:id`, …). It is now a
 * section inside Settings, so an old bookmark must not land on a blank screen: the settings modal
 * opens directly on the "System data" section and the router falls back to the settings/"more"
 * page. This keeps links in old conversations and docs working with one click.
 */
import React, { useEffect } from 'react'
import { Navigate } from 'react-router-dom'
import { openSettingsModal } from '@renderer/components/system/settings/settings-modal-state'

const DataLegacyRedirect: React.FC = () => {
  useEffect(() => {
    openSettingsModal('systemData')
  }, [])

  return <Navigate to="/more" replace />
}

export default DataLegacyRedirect
