/**
 * Lock screen settings, moved out of General settings into System data -> Vault.
 *
 * The lock screen and the vault are one gate now, so their settings live together: Esc / startup /
 * minimize / idle locking is configured here, next to the vault it protects. The screen is unlocked
 * with the vault factors, so there is no passcode row any more; without a vault there is nothing to
 * unlock the screen with, and the switch stays disabled until one is created.
 *
 * The main process keeps the enable/auto-lock state (the renderer only ever sees a snapshot and
 * sends typed commands), exactly like the previous General settings section.
 */
import React, { useCallback, useEffect, useMemo } from 'react'
import { App, Select, Switch } from '@renderer/ui'
import { RiLockLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import {
  SettingBlock,
  SettingRow,
  SettingsSection
} from '@renderer/components/system/settings/SettingsUI'
import { configureLock, installLockScreenBridge, useLockScreenState } from './lock-screen-state'
import { AUTO_LOCK_MINUTES_OPTIONS } from '@shared/lock'

const LockScreenSettings: React.FC<{
  /** True once a vault exists: without it the screen cannot be unlocked, so it cannot be enabled. */
  readonly vaultInitialized: boolean
}> = ({ vaultInitialized }) => {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const lockState = useLockScreenState()

  useEffect(() => installLockScreenBridge(), [])

  const handleLockViewChange = useCallback(
    async (checked: boolean): Promise<void> => {
      try {
        await configureLock({ enabled: checked })
      } catch (error) {
        message.error(t('common.message.saveFailedWithReason', { reason: String(error) }))
      }
    },
    [message, t]
  )

  const handleAutoLockChange = useCallback(
    async (minutes: number): Promise<void> => {
      try {
        await configureLock({ autoLockMinutes: minutes })
      } catch (error) {
        message.error(t('common.message.saveFailedWithReason', { reason: String(error) }))
      }
    },
    [message, t]
  )

  /** Auto-lock dropdown: the main-process enum, so a new tier cannot be invisible in the UI. */
  const autoLockOptions = useMemo(
    () =>
      AUTO_LOCK_MINUTES_OPTIONS.map((minutes) => ({
        value: minutes,
        label:
          minutes === 0
            ? t('data.vault.lockSettings.autoLockOff')
            : t('data.vault.lockSettings.autoLockMinutes', { minutes })
      })),
    [t]
  )

  return (
    <SettingsSection
      title={t('data.vault.lockSettings.sectionTitle')}
      icon={<RiLockLine size={14} />}
      description={t('data.vault.lockSettings.sectionDescription')}
    >
      <SettingRow
        title={t('data.vault.lockSettings.enableTitle')}
        description={t('data.vault.lockSettings.enableDescription')}
        control={
          <Switch
            checked={lockState.enabled}
            disabled={!vaultInitialized}
            onChange={(checked) => void handleLockViewChange(checked)}
          />
        }
      />
      <SettingRow
        title={t('data.vault.lockSettings.autoLockTitle')}
        description={t('data.vault.lockSettings.autoLockDescription')}
        control={
          <Select
            value={lockState.autoLockMinutes}
            onChange={(value: number) => void handleAutoLockChange(value)}
            options={autoLockOptions}
            disabled={!lockState.enabled}
            style={{ width: 150 }}
          />
        }
      />
      <SettingBlock>
        {vaultInitialized
          ? t('data.vault.lockSettings.vaultUnlockHint')
          : t('data.vault.lockSettings.requiresVault')}
      </SettingBlock>
    </SettingsSection>
  )
}

export default LockScreenSettings
