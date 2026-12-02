import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { Switch, Segmented, Select } from 'antd'
import { BgColorsOutlined, NotificationOutlined, TranslationOutlined } from '@ant-design/icons'
import { useMessage } from '@renderer/hooks/useMessage'
import { useTheme } from '@renderer/hooks/useTheme'
import { useLanguage } from '@renderer/hooks/useLanguage'
import { useTranslation } from '@renderer/i18n'
import type { SystemSettings, ThemeMode, AppLanguage } from '@renderer/types/settings'
import { NOTIFICATION_SETTING_KINDS, resolveNotificationPreferences } from '@shared/notifications'
import { SettingsPageHeader, SettingsSection, SettingRow } from './SettingsUI'

/**
 * General settings: interface language, theme, tray and OS notifications.
 *
 * The lock screen settings (enable / auto-lock) moved to Settings -> System data -> Vault, next to
 * the vault whose factors unlock the screen (see `LockScreenSettings.tsx`).
 */
const GeneralSettings: React.FC = () => {
  const { t } = useTranslation()
  const { viewMessage } = useMessage()
  const { themeMode, setThemeMode } = useTheme()
  const { language, setLanguage } = useLanguage()

  const [settings, setSettings] = useState<SystemSettings | null>(null)
  /** Effective notification preferences (defaults merged with the persisted value) */
  const notificationPrefs = resolveNotificationPreferences(settings?.notifications)

  const loadSettings = useCallback(async () => {
    const msgKey = 'general-settings-load'
    try {
      const result = await window.api.systemSettings.getAll()
      setSettings(result)
    } catch (error) {
      viewMessage(
        msgKey,
        'error',
        t('common.message.loadFailedWithReason', { reason: String(error) })
      )
    }
  }, [viewMessage, t])

  useEffect(() => {
    loadSettings().then()
  }, [loadSettings])

  const updateSettings = async (updates: Partial<SystemSettings>): Promise<void> => {
    const msgKey = 'general-settings-save'
    try {
      viewMessage(msgKey, 'loading', t('common.action.saving'))
      await window.api.systemSettings.update(updates)
      viewMessage(msgKey, 'success', t('common.action.saveSuccess'), 2)
      await loadSettings()
    } catch (error) {
      viewMessage(
        msgKey,
        'error',
        t('common.message.saveFailedWithReason', { reason: String(error) })
      )
    }
  }

  const handleThemeChange = (value: string | number): void => {
    setThemeMode(value as ThemeMode).then()
  }

  const handleLanguageChange = (value: AppLanguage): void => {
    setLanguage(value).then()
  }

  /** The language dropdown has only two entries; each language name is written in its own language, so it explains itself in either UI */
  const languageOptions = useMemo(
    () => [
      { value: 'zh-CN' as AppLanguage, label: t('common.language.zhCN') },
      { value: 'en-US' as AppLanguage, label: t('common.language.enUS') }
    ],
    [t]
  )

  return (
    <div>
      <SettingsPageHeader
        title={t('settings.general.pageTitle')}
        description={t('settings.general.pageDescription')}
      />

      {/* UI language */}
      <SettingsSection
        title={t('settings.general.language.sectionTitle')}
        icon={<TranslationOutlined size={14} />}
        description={t('settings.general.language.sectionDescription')}
      >
        <SettingRow
          title={t('settings.general.language.rowTitle')}
          description={t('settings.general.language.rowDescription')}
          control={
            <Select
              value={language}
              onChange={handleLanguageChange}
              options={languageOptions}
              style={{ width: 160 }}
            />
          }
        />
      </SettingsSection>

      {/* Theme settings */}
      <SettingsSection
        title={t('settings.general.theme.sectionTitle')}
        icon={<BgColorsOutlined size={14} />}
        description={t('settings.general.theme.sectionDescription')}
      >
        <SettingRow
          title={t('settings.general.theme.rowTitle')}
          description={t('settings.general.theme.rowDescription')}
          control={
            <Segmented
              value={themeMode}
              onChange={handleThemeChange}
              options={[
                { label: t('settings.general.theme.light'), value: 'light' },
                { label: t('settings.general.theme.dark'), value: 'dark' },
                { label: t('settings.general.theme.auto'), value: 'auto' }
              ]}
            />
          }
        />
      </SettingsSection>

      {/* System tray settings */}
      <SettingsSection
        title={t('settings.general.tray.sectionTitle')}
        icon={<NotificationOutlined size={14} />}
        description={t('settings.general.tray.sectionDescription')}
      >
        <SettingRow
          title={t('settings.general.tray.rowTitle')}
          description={t('settings.general.tray.rowDescription')}
          control={
            <Switch
              checked={settings?.tray?.closeToTray ?? true}
              onChange={(checked) => updateSettings({ tray: { closeToTray: checked } })}
            />
          }
        />
      </SettingsSection>

      {/* OS notifications: what the app may raise while the user is elsewhere */}
      <SettingsSection
        title={t('settings.general.notifications.sectionTitle')}
        icon={<NotificationOutlined size={14} />}
        description={t('settings.general.notifications.sectionDescription')}
      >
        <SettingRow
          title={t('settings.general.notifications.enableTitle')}
          description={t('settings.general.notifications.enableDescription')}
          control={
            <Switch
              checked={notificationPrefs.enabled}
              onChange={(checked) =>
                void updateSettings({ notifications: { ...notificationPrefs, enabled: checked } })
              }
            />
          }
        />
        <SettingRow
          title={t('settings.general.notifications.onlyWhenInactiveTitle')}
          description={t('settings.general.notifications.onlyWhenInactiveDescription')}
          control={
            <Switch
              disabled={!notificationPrefs.enabled}
              checked={notificationPrefs.onlyWhenInactive}
              onChange={(checked) =>
                void updateSettings({
                  notifications: { ...notificationPrefs, onlyWhenInactive: checked }
                })
              }
            />
          }
        />
        {NOTIFICATION_SETTING_KINDS.map((kind) => (
          <SettingRow
            key={kind}
            title={t(`settings.general.notifications.kinds.${kind}`)}
            control={
              <Switch
                disabled={!notificationPrefs.enabled}
                checked={notificationPrefs.kinds[kind]}
                onChange={(checked) =>
                  void updateSettings({
                    notifications: {
                      ...notificationPrefs,
                      kinds: { ...notificationPrefs.kinds, [kind]: checked }
                    }
                  })
                }
              />
            }
          />
        ))}
      </SettingsSection>
    </div>
  )
}

export default GeneralSettings
