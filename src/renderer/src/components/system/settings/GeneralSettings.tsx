import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Switch, Segmented, Select, Slider, Button, Popconfirm } from 'antd'
import {
  BgColorsOutlined,
  NotificationOutlined,
  SmileOutlined,
  TranslationOutlined
} from '@ant-design/icons'
import { useMessage } from '@renderer/hooks/useMessage'
import { useTheme } from '@renderer/hooks/useTheme'
import { useLanguage } from '@renderer/hooks/useLanguage'
import { useTranslation } from '@renderer/i18n'
import type { SystemSettings, ThemeMode, AppLanguage } from '@renderer/types/settings'
import { NOTIFICATION_SETTING_KINDS, resolveNotificationPreferences } from '@shared/notifications'
import {
  PET_DEFAULT_SCALE,
  PET_MAX_SCALE,
  PET_MIN_SCALE,
  normalizePetScale,
  type PetModelsSnapshot,
  type PetStateSnapshot
} from '@shared/pet'
import {
  resolvePetInteractionPreferences,
  type PetInteractionPreferences
} from '@shared/pet-interactions'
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

  const [petState, setPetState] = useState<PetStateSnapshot | null>(null)
  const [petModels, setPetModels] = useState<PetModelsSnapshot | null>(null)
  const petScaleTimer = useRef<number | null>(null)

  const petInteractions = resolvePetInteractionPreferences(petState?.interactions)

  const activePetModel = petModels?.activeId ?? null
  const activePetModelName =
    petModels?.models.find((model) => model.id === activePetModel)?.name ?? null
  const petModelTitle = activePetModelName
    ? t('settings.general.pet.modelActiveTitle', { name: activePetModelName })
    : t('settings.general.pet.modelTitle')
  const canDeletePetModel = Boolean(activePetModel)

  const timeOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = []
    for (let minutes = 0; minutes < 24 * 60; minutes += 30) {
      const hour = Math.floor(minutes / 60)
      const minute = minutes % 60
      const value = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
      options.push({ value, label: value })
    }
    return options
  }, [])

  const loadPetState = useCallback(async () => {
    try {
      const [state, models] = await Promise.all([
        window.api.pet.getState(),
        window.api.pet.listModels()
      ])
      setPetState(state)
      setPetModels(models)
    } catch {
      // The pet is optional; keep the section usable with defaults if its bridge is unavailable.
    }
  }, [])

  useEffect(() => {
    loadPetState().then()
  }, [loadPetState])

  useEffect(
    () => () => {
      if (petScaleTimer.current !== null) window.clearTimeout(petScaleTimer.current)
    },
    []
  )

  const petScalePercent = Math.round((petState?.scale ?? PET_DEFAULT_SCALE) * 100)

  const handlePetEnabled = (enabled: boolean): void => {
    if (enabled) window.api.pet.show()
    else window.api.pet.hide()
    setPetState((previous) => (previous ? { ...previous, visible: enabled } : previous))
  }

  const handlePetScale = (percent: number): void => {
    const scale = normalizePetScale(percent / 100)
    setPetState((previous) => (previous ? { ...previous, scale } : previous))
    if (petScaleTimer.current !== null) window.clearTimeout(petScaleTimer.current)
    petScaleTimer.current = window.setTimeout(() => {
      petScaleTimer.current = null
      void window.api.pet
        .setScale(scale)
        .then((applied) =>
          setPetState((previous) => (previous ? { ...previous, scale: applied } : previous))
        )
        .catch(() => undefined)
    }, 120)
  }

  const updatePetInteractions = (patch: Partial<PetInteractionPreferences>): void => {
    setPetState((previous) => {
      if (!previous) return previous
      return {
        ...previous,
        interactions: resolvePetInteractionPreferences({
          ...previous.interactions,
          ...patch,
          quietHours: { ...previous.interactions.quietHours, ...patch.quietHours }
        })
      }
    })
    void window.api.pet
      .setInteractions(patch)
      .then((applied) =>
        setPetState((previous) => (previous ? { ...previous, interactions: applied } : previous))
      )
      .catch(() => undefined)
  }

  const resetPetPosition = (): void => {
    void window.api.pet.resetPosition().then(() => {
      viewMessage('pet-reset-position', 'success', t('settings.general.pet.resetPositionDone'), 2)
    })
  }

  const handlePetModelChange = (value: string): void => {
    void window.api.pet
      .selectModel(value)
      .then((snapshot) => setPetModels(snapshot))
      .catch(() => undefined)
  }

  const handleImportPetModel = (): void => {
    void window.api.pet
      .importModel()
      .then((snapshot) => {
        if (!snapshot) {
          viewMessage(
            'pet-model-import',
            'info',
            t('settings.general.pet.modelImportCanceled'),
            2
          )
          return
        }
        setPetModels(snapshot)
        viewMessage(
          'pet-model-import',
          'success',
          t('settings.general.pet.modelImportSuccess'),
          2
        )
      })
      .catch((error) =>
        viewMessage(
          'pet-model-import',
          'error',
          `${t('settings.general.pet.modelImportFailed')}: ${String(error)}`
        )
      )
  }

  const handleDeletePetModel = (): void => {
    if (!activePetModel) return
    void window.api.pet
      .deleteModel(activePetModel)
      .then((snapshot) => {
        setPetModels(snapshot)
        viewMessage(
          'pet-model-delete',
          'success',
          t('settings.general.pet.modelDeleteSuccess'),
          2
        )
      })
      .catch((error) =>
        viewMessage(
          'pet-model-delete',
          'error',
          `${t('settings.general.pet.modelDeleteFailed')}: ${String(error)}`
        )
      )
  }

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

      {/* Desktop pet: visibility and size */}
      <SettingsSection
        title={t('settings.general.pet.sectionTitle')}
        icon={<SmileOutlined size={14} />}
        description={t('settings.general.pet.sectionDescription')}
      >
        <SettingRow
          title={t('settings.general.pet.enableTitle')}
          description={t('settings.general.pet.enableDescription')}
          control={
            <Switch
              checked={petState?.visible ?? true}
              onChange={handlePetEnabled}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.scaleTitle')}
          description={t('settings.general.pet.scaleDescription')}
          control={
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: 280 }}>
              <Slider
                min={Math.round(PET_MIN_SCALE * 100)}
                max={Math.round(PET_MAX_SCALE * 100)}
                value={petScalePercent}
                onChange={handlePetScale}
                style={{ flex: 1, margin: 0 }}
              />
              <span style={{ minWidth: 42, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {petScalePercent}%
              </span>
            </div>
          }
        />
        <SettingRow
          title={petModelTitle}
          help={`${t('settings.general.pet.modelDescription')} · ${t('settings.general.pet.modelPackageOnly')}`}
          control={
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {(petModels?.models.length ?? 0) > 0 && (
                <Select
                  style={{ width: 190 }}
                  value={activePetModel ?? undefined}
                  placeholder={t('settings.general.pet.modelSelectPlaceholder')}
                  onChange={handlePetModelChange}
                  options={(petModels?.models ?? []).map((model) => ({
                    value: model.id,
                    label: model.name
                  }))}
                />
              )}
              <Button onClick={handleImportPetModel}>
                {t('settings.general.pet.importModel')}
              </Button>
              <Popconfirm
                title={t('settings.general.pet.modelDeleteConfirm')}
                onConfirm={handleDeletePetModel}
                disabled={!canDeletePetModel}
              >
                <Button danger disabled={!canDeletePetModel}>
                  {t('settings.general.pet.deleteModel')}
                </Button>
              </Popconfirm>
            </div>
          }
        />
        <SettingRow
          title={t('settings.general.pet.assistantTitle')}
          description={t('settings.general.pet.assistantDescription')}
          control={
            <Switch
              checked={petInteractions.assistant}
              onChange={(checked) => updatePetInteractions({ assistant: checked })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.notificationsTitle')}
          description={t('settings.general.pet.notificationsDescription')}
          control={
            <Switch
              checked={petInteractions.notifications}
              onChange={(checked) => updatePetInteractions({ notifications: checked })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.schedulesTitle')}
          description={t('settings.general.pet.schedulesDescription')}
          control={
            <Switch
              checked={petInteractions.schedules}
              onChange={(checked) => updatePetInteractions({ schedules: checked })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.pluginsTitle')}
          description={t('settings.general.pet.pluginsDescription')}
          control={
            <Switch
              checked={petInteractions.plugins}
              onChange={(checked) => updatePetInteractions({ plugins: checked })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.systemTitle')}
          description={t('settings.general.pet.systemDescription')}
          control={
            <Switch
              checked={petInteractions.system}
              onChange={(checked) => updatePetInteractions({ system: checked })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.musicTitle')}
          description={t('settings.general.pet.musicDescription')}
          control={
            <Switch
              checked={petInteractions.music}
              onChange={(checked) => updatePetInteractions({ music: checked })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.modeTitle')}
          description={t('settings.general.pet.modeDescription')}
          control={
            <Segmented
              value={petInteractions.mode}
              onChange={(value) =>
                updatePetInteractions({
                  mode: value === 'animation' ? 'animation' : 'bubble'
                })
              }
              options={[
                {
                  label: t('settings.general.pet.modeAnimation'),
                  value: 'animation'
                },
                { label: t('settings.general.pet.modeBubble'), value: 'bubble' }
              ]}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.wakeTitle')}
          description={t('settings.general.pet.wakeDescription')}
          control={
            <Switch
              checked={petInteractions.wakeOnAlert}
              onChange={(checked) => updatePetInteractions({ wakeOnAlert: checked })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.quietTitle')}
          description={t('settings.general.pet.quietDescription')}
          control={
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Switch
                checked={petInteractions.quietHours.enabled}
                onChange={(checked) =>
                  updatePetInteractions({
                    quietHours: { ...petInteractions.quietHours, enabled: checked }
                  })
                }
              />
              <Select
                size="small"
                style={{ width: 88 }}
                disabled={!petInteractions.quietHours.enabled}
                value={petInteractions.quietHours.start}
                options={timeOptions}
                onChange={(start) =>
                  updatePetInteractions({
                    quietHours: { ...petInteractions.quietHours, start }
                  })
                }
              />
              <span style={{ opacity: 0.6 }}>—</span>
              <Select
                size="small"
                style={{ width: 88 }}
                disabled={!petInteractions.quietHours.enabled}
                value={petInteractions.quietHours.end}
                options={timeOptions}
                onChange={(end) =>
                  updatePetInteractions({
                    quietHours: { ...petInteractions.quietHours, end }
                  })
                }
              />
            </div>
          }
        />
        <SettingRow
          title={t('settings.general.pet.bubbleDurationTitle')}
          description={t('settings.general.pet.bubbleDurationDescription')}
          control={
            <Select
              style={{ width: 110 }}
              value={petInteractions.bubbleDurationMs}
              options={[3000, 5000, 6500, 8000, 12000].map((ms) => ({
                value: ms,
                label: t('settings.general.pet.seconds', { count: Math.round(ms / 1000) })
              }))}
              onChange={(bubbleDurationMs) => updatePetInteractions({ bubbleDurationMs })}
            />
          }
        />
        <SettingRow
          title={t('settings.general.pet.resetPosition')}
          control={<Button onClick={resetPetPosition}>{t('settings.general.pet.resetPosition')}</Button>}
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
