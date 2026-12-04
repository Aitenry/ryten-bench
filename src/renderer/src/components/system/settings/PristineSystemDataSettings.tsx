/**
 * "System data" settings section in a pristine build.
 *
 * The local-only edition has no account, sync transport or online catalog, so there is nothing to
 * switch between: the section is the vault alone, without the segmented control, the backup
 * catalog, the sync scope or the storage overview. The connected edition keeps all four views
 * (`SystemDataSettings.tsx`); `electron.vite.config.ts` selects one file per edition, so a
 * pristine bundle never traverses the other edition's module graph.
 */
import React from 'react'
import { useTranslation } from '@renderer/i18n'
import VaultView from '@renderer/pages/data/VaultView'
import { SettingsPageHeader } from './SettingsUI'

const PristineSystemDataSettings: React.FC = () => {
  const { t } = useTranslation()

  return (
    <div data-settings-section="systemData">
      <SettingsPageHeader
        title={t('settings.nav.systemData')}
        description={t('data.sections.vault.description')}
      />
      <div data-system-data-section="vault">
        <VaultView embedded showRefresh={false} />
      </div>
    </div>
  )
}

export default PristineSystemDataSettings
