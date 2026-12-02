/**
 * "System data" settings section.
 *
 * The data platform used to be a top-level area with its own sidebar entry and `/data/**` routes.
 * The product decision is that it is not a separate menu: the same content now lives inside
 * Settings under the general group, with an in-panel segmented control for the four views.
 *
 * The views themselves (Overview / Backups / Sync / Vault) are unchanged business UI built on the
 * shared `SettingsUI` primitives; this component only owns the section selection and the inline
 * backup detail state. The backup detail therefore replaces the list inside the panel instead of
 * navigating to a route.
 */
import React, { useCallback, useMemo, useState } from 'react'
import { Segmented } from 'antd'
import { useTranslation } from '@renderer/i18n'
import {
  DATA_SECTIONS,
  DEFAULT_DATA_SECTION,
  type DataSectionId
} from '@renderer/navigation/dataNav'
import { SettingsPageHeader } from './SettingsUI'
import BackupDetailView from '@renderer/pages/data/BackupDetailView'
import BackupsView from '@renderer/pages/data/BackupsView'
import OverviewView from '@renderer/pages/data/OverviewView'
import SyncView from '@renderer/pages/data/SyncView'
import VaultView from '@renderer/pages/data/VaultView'

const SystemDataSettings: React.FC = () => {
  const { t } = useTranslation()
  /** Active section (Overview by default). */
  const [section, setSection] = useState<DataSectionId>(DEFAULT_DATA_SECTION)
  /** Backup opened inline from the catalog; `null` shows the catalog list. */
  const [backupId, setBackupId] = useState<string | null>(null)

  /**
   * Switch sections. Selecting the backups section always returns to the catalog list, so the
   * segmented control is also the way out of an open backup detail.
   */
  const openSection = useCallback((next: DataSectionId): void => {
    setSection(next)
    setBackupId(null)
  }, [])

  const options = useMemo(
    () =>
      DATA_SECTIONS.map((item) => {
        const Icon = item.icon
        return {
          value: item.id,
          label: t(item.labelKey as never),
          icon: <Icon size={14} />
        }
      }),
    [t]
  )

  let content: React.ReactNode
  if (section === 'backups') {
    content = backupId ? (
      <BackupDetailView
        embedded
        backupId={backupId}
        onBack={() => setBackupId(null)}
        onOpenSection={openSection}
      />
    ) : (
      <BackupsView
        embedded
        onOpenBackup={setBackupId}
        onOpenSection={openSection}
      />
    )
  } else if (section === 'sync') {
    content = <SyncView embedded />
  } else if (section === 'vault') {
    content = <VaultView embedded />
  } else {
    content = <OverviewView embedded onOpenSection={openSection} />
  }

  return (
    <div data-settings-section="systemData">
      <SettingsPageHeader
        title={t('settings.nav.systemData')}
        description={t('settings.systemData.pageDescription')}
      />
      <Segmented
        value={section}
        options={options}
        onChange={(value) => openSection(value as DataSectionId)}
        style={{ marginBottom: 16 }}
      />
      <div data-system-data-section={section}>{content}</div>
    </div>
  )
}

export default SystemDataSettings
