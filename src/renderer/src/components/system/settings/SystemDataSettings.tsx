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

  /**
   * Section switcher passed to every view as the leading control of its toolbar row: the switcher
   * and the view's page actions must stay on one line (see `EmbeddedDataHeader`).
   *
   * The label styles are explicit because the segmented item label is a plain block by default: the
   * icon and the name must share one row, vertically centered, and must never wrap onto a second
   * line.
   */
  const sectionSwitcher = useMemo(
    () => (
      <Segmented
        value={section}
        options={options}
        onChange={(value) => openSection(value as DataSectionId)}
        styles={{
          label: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            whiteSpace: 'nowrap',
            lineHeight: 1
          },
          icon: { display: 'inline-flex', alignItems: 'center', lineHeight: 0 }
        }}
      />
    ),
    [options, openSection, section]
  )

  let content: React.ReactNode
  if (section === 'backups') {
    content = backupId ? (
      <BackupDetailView
        embedded
        toolbar={sectionSwitcher}
        backupId={backupId}
        onBack={() => setBackupId(null)}
        onOpenSection={openSection}
      />
    ) : (
      <BackupsView
        embedded
        toolbar={sectionSwitcher}
        onOpenBackup={setBackupId}
        onOpenSection={openSection}
      />
    )
  } else if (section === 'sync') {
    content = <SyncView embedded toolbar={sectionSwitcher} />
  } else if (section === 'vault') {
    content = <VaultView embedded toolbar={sectionSwitcher} />
  } else {
    content = <OverviewView embedded toolbar={sectionSwitcher} onOpenSection={openSection} />
  }

  return (
    <div data-settings-section="systemData">
      <SettingsPageHeader
        title={t('settings.nav.systemData')}
        description={t('settings.systemData.pageDescription')}
      />
      <div data-system-data-section={section}>{content}</div>
    </div>
  )
}

export default SystemDataSettings
