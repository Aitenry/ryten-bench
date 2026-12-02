/**
 * Vault section of Settings -> System data: initialize, unlock, lock and fingerprint (WebAuthn PRF).
 *
 * The vault is the local encryption boundary. This section is a convenience surface over the
 * `data-platform:vault-*` channels; the main process owns all key material.
 *
 * ## Fingerprint (WebAuthn PRF)
 *
 * PRF capability is a renderer concern (`isPrfAvailable()`); enrollment state comes from the public
 * `VaultStatusDto.prf` fields, so the page can decide what to show while the vault is still locked:
 *
 * - capable + unlocked + no PRF slot → "Register fingerprint": one user gesture runs
 *   `createPrfCredential()` and forwards the credential id + 32-byte PRF output to
 *   `data-platform:vault:enroll-prf`. The output is used once by the main process and is never
 *   stored in component state or logged.
 * - capable + locked + a PRF slot → "Unlock with fingerprint": `assertPrf()` then
 *   `unlockVault({ kind: 'webauthn-prf', … })`.
 * - capable + locked + no PRF slot, or an incapable device → the fingerprint control is hidden.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { Alert, App, Button, Input, Segmented, Skeleton, Switch, Tag, theme } from 'antd'
import {
  RiFileCopyLine,
  RiFingerprintLine,
  RiLockLine,
  RiLockUnlockLine,
  RiRefreshLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { DataPlatformFailure, ProfileVaultMode, VaultState } from '@shared/data-platform/api'
import {
  SettingBlock,
  SettingRow,
  SettingsPageHeader,
  SettingsSection
} from '@renderer/components/system/settings/SettingsUI'
import {
  PrfError,
  assertPrf,
  createPrfCredential,
  isPrfAvailable,
  type PrfErrorCode
} from '@renderer/vault/webauthn-prf'
import { DataFailureAlert } from './DataFailureAlert'
import EmbeddedDataHeader from './EmbeddedDataHeader'
import { failureFromError } from './errors'
import { useDataResource } from './useDataResource'
import { profileModeKey, slotKindKey, vaultStateKey } from './vaultLabels'

/** Minimum passphrase length the setup form asks for (the core only rejects empty input). */
const MIN_PASSPHRASE_LENGTH = 8

/** Account name shown by the platform authenticator when the vault credential is registered. */
const PRF_USER_NAME = 'RytenBench vault'

type UnlockMode = 'passphrase' | 'recovery-code'
type PrfState = 'checking' | 'available' | 'unavailable'

/** Translated failure copy of the renderer-side WebAuthn flows. */
const PRF_ERROR_KEYS: Record<PrfErrorCode, string> = {
  cancelled: 'data.vault.prfCancelled',
  unsupported: 'data.vault.prfUnsupported',
  'insecure-context': 'data.vault.prfInsecureContext',
  'already-registered': 'data.vault.prfAlreadyRegistered',
  unavailable: 'data.vault.prfUnavailable',
  unknown: 'data.vault.prfFailed'
}

/** Tag color for a vault state. */
function vaultStateColor(state: VaultState): string | undefined {
  if (state === 'unlocked') return 'green'
  if (state === 'locked') return 'orange'
  return undefined
}

/** Tag color for the at-rest profile mode. */
function profileModeColor(mode: ProfileVaultMode | undefined): string | undefined {
  if (mode === 'sealed') return 'green'
  if (mode === 'sealing' || mode === 'unsealing') return 'blue'
  if (mode === 'error') return 'red'
  return undefined
}

/**
 * Masks the opaque credential id for display. The id is not secret, but it is long and noisy; only
 * enough characters to recognize the enrolled device are shown.
 */
function maskCredentialId(credentialId: string): string {
  if (credentialId.length <= 12) return '••••••'
  return `${credentialId.slice(0, 6)}…${credentialId.slice(-4)}`
}


const VaultView: React.FC<{
  /** Rendered inside the System data panel: the panel owns the page header and tabs. */
  embedded?: boolean
  /** Panel-owned leading control of the toolbar row (the section switcher). */
  toolbar?: React.ReactNode
}> = ({ embedded = false, toolbar }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message } = App.useApp()

  const status = useDataResource(useCallback(() => window.api.dataPlatform.getVaultStatus(), []))

  /**
   * At-rest profile state. Separate from the key state above: while the app is locked the vault
   * stays unlocked in memory (so the code unlock can reopen the profile) but the container is the
   * only copy on disk.
   */
  const profile = useDataResource(
    useCallback(() => window.api.dataPlatform.getProfileVaultStatus(), [])
  )

  // ── Profile sealing preference (`vault.sealOnLock`, default on) ─────────────────────────────
  const [sealOnLock, setSealOnLock] = useState(true)
  const [sealOnLockBusy, setSealOnLockBusy] = useState(false)
  useEffect(() => {
    let cancelled = false
    void window.api.systemSettings
      .getAll()
      .then((settings) => {
        if (cancelled) return
        // A missing section/value is the default (on), matching the main-process fallback.
        setSealOnLock(settings.vault?.sealOnLock !== false)
      })
      .catch((error) => {
        console.error('[Vault] Failed to read the profile sealing setting:', error)
      })
    return (): void => {
      cancelled = true
    }
  }, [])

  const handleSealOnLockChange = useCallback(
    async (checked: boolean): Promise<void> => {
      setSealOnLock(checked)
      setSealOnLockBusy(true)
      try {
        await window.api.systemSettings.update({ vault: { sealOnLock: checked } })
        message.success(
          checked ? t('data.vault.sealOnLockEnabled') : t('data.vault.sealOnLockDisabled')
        )
      } catch {
        // Revert the optimistic switch: the main process kept the old value.
        setSealOnLock(!checked)
        message.error(t('data.vault.sealOnLockSaveFailed'))
      } finally {
        setSealOnLockBusy(false)
      }
    },
    [message, t]
  )

  // Renderer capability probe only (never an unlock attempt).
  const [prfState, setPrfState] = useState<PrfState>('checking')
  useEffect(() => {
    let cancelled = false
    void isPrfAvailable()
      .then((available) => {
        if (!cancelled) setPrfState(available ? 'available' : 'unavailable')
      })
      .catch(() => {
        if (!cancelled) setPrfState('unavailable')
      })
    return (): void => {
      cancelled = true
    }
  }, [])

  // ── Initialize form ─────────────────────────────────────────────────────────────────────────
  const [passphrase, setPassphrase] = useState('')
  const [passphraseConfirm, setPassphraseConfirm] = useState('')
  const [initializing, setInitializing] = useState(false)
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)

  // ── Unlock form ─────────────────────────────────────────────────────────────────────────────
  const [unlockMode, setUnlockMode] = useState<UnlockMode>('passphrase')
  const [unlockValue, setUnlockValue] = useState('')
  const [unlocking, setUnlocking] = useState(false)

  const [actionFailure, setActionFailure] = useState<DataPlatformFailure | null>(null)
  const [locking, setLocking] = useState(false)

  // ── Fingerprint (WebAuthn PRF) ──────────────────────────────────────────────────────────────
  /** One in-flight platform-authenticator prompt (enrollment or unlock); avoids double prompts. */
  const [prfBusy, setPrfBusy] = useState(false)
  /** Translated renderer-side WebAuthn failure (cancel, unsupported, …). */
  const [prfError, setPrfError] = useState<string | null>(null)

  const vaultStatus = status.data
  const state = vaultStatus?.state

  // The main process cannot probe the authenticator, so its `available` flag stays false; the
  // renderer's capability probe is combined with it here.
  const prfSupported = prfState === 'available' || vaultStatus?.prf.available === true
  const prfEnrolled = vaultStatus?.prf.enrolled === true
  const prfCredentialId = vaultStatus?.prf.credentialId ?? null

  /** Maps a renderer WebAuthn failure to the translated copy of its stable code. */
  const prfErrorMessage = useCallback(
    (error: unknown): string => {
      const code: PrfErrorCode = error instanceof PrfError ? error.code : 'unknown'
      return t(PRF_ERROR_KEYS[code] as never)
    },
    [t]
  )

  const passphraseTooShort =
    passphrase.length > 0 && passphrase.length < MIN_PASSPHRASE_LENGTH
  const passphraseMismatch = passphraseConfirm.length > 0 && passphrase !== passphraseConfirm
  const canInitialize =
    passphrase.length >= MIN_PASSPHRASE_LENGTH &&
    passphrase === passphraseConfirm &&
    !initializing

  const handleInitialize = useCallback(async (): Promise<void> => {
    if (!canInitialize) return
    setInitializing(true)
    setActionFailure(null)
    try {
      const result = await window.api.dataPlatform.initializeVault({ passphrase })
      if (result.ok) {
        setRecoveryCode(result.data.recoveryCode)
        setPassphrase('')
        setPassphraseConfirm('')
        message.success(t('data.vault.initialized'))
        status.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setInitializing(false)
    }
  }, [canInitialize, message, passphrase, status, t])

  const handleUnlock = useCallback(async (): Promise<void> => {
    const value = unlockValue.trim()
    if (value.length === 0 || unlocking) return
    setUnlocking(true)
    setActionFailure(null)
    try {
      const factor =
        unlockMode === 'passphrase'
          ? ({ kind: 'passphrase', passphrase: unlockValue } as const)
          : ({ kind: 'recovery-code', code: value } as const)
      const result = await window.api.dataPlatform.unlockVault({ factor })
      if (result.ok) {
        setUnlockValue('')
        message.success(t('data.vault.unlocked'))
        status.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setUnlocking(false)
    }
  }, [message, status, t, unlockMode, unlockValue, unlocking])

  const handleRegisterPrf = useCallback(async (): Promise<void> => {
    if (prfBusy) return
    setPrfBusy(true)
    setActionFailure(null)
    setPrfError(null)
    try {
      // Runs inside the click's user gesture: the platform authenticator prompt appears here.
      const credential = await createPrfCredential({ userName: PRF_USER_NAME })
      // The PRF output is secret-equivalent. It is forwarded to the main process exactly once and is
      // never stored in component state, written to storage or logged; the reference dies with this
      // invocation.
      const result = await window.api.dataPlatform.enrollPrf({
        credentialId: credential.credentialId,
        prfOutput: credential.prfOutput
      })
      if (result.ok) {
        message.success(t('data.vault.prfEnrolledSuccess'))
        status.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setPrfError(prfErrorMessage(error))
    } finally {
      setPrfBusy(false)
    }
  }, [message, prfBusy, prfErrorMessage, status, t])

  const handleUnlockWithPrf = useCallback(async (): Promise<void> => {
    if (prfBusy || !prfCredentialId) return
    setPrfBusy(true)
    setActionFailure(null)
    setPrfError(null)
    try {
      // Same rule as enrollment: the assertion must run inside this click's user gesture.
      const assertion = await assertPrf({ credentialId: prfCredentialId })
      const result = await window.api.dataPlatform.unlockVault({
        factor: {
          kind: 'webauthn-prf',
          credentialId: prfCredentialId,
          prfOutput: assertion.prfOutput
        }
      })
      if (result.ok) {
        message.success(t('data.vault.unlocked'))
        status.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setPrfError(prfErrorMessage(error))
    } finally {
      setPrfBusy(false)
    }
  }, [message, prfBusy, prfCredentialId, prfErrorMessage, status, t])

  const handleLock = useCallback(async (): Promise<void> => {
    setLocking(true)
    setActionFailure(null)
    try {
      const result = await window.api.dataPlatform.lockVault()
      if (result.ok) {
        message.success(t('data.vault.locked'))
        status.reload()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setLocking(false)
    }
  }, [message, status, t])

  const handleCopyRecoveryCode = useCallback(async (): Promise<void> => {
    if (!recoveryCode) return
    try {
      await navigator.clipboard.writeText(recoveryCode)
      message.success(t('data.vault.recoveryCopied'))
    } catch {
      message.error(t('data.common.copyFailed'))
    }
  }, [message, recoveryCode, t])

  const statusSection = (
    <SettingsSection
      title={t('data.vault.stateTitle')}
      extra={
        state === 'unlocked' ? (
          <Button
            size="small"
            icon={<RiLockLine size={13} />}
            loading={locking}
            onClick={() => void handleLock()}
          >
            {locking ? t('data.vault.locking') : t('data.vault.lock')}
          </Button>
        ) : undefined
      }
    >
      <SettingRow
        title={t('data.vault.state')}
        control={
          <Tag color={state ? vaultStateColor(state) : undefined} style={{ marginInlineEnd: 0 }}>
            {state ? t(vaultStateKey(state) as never) : '—'}
          </Tag>
        }
      />
      <SettingRow
        title={t('data.vault.version')}
        control={
          <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
            {vaultStatus?.version ?? '—'}
          </span>
        }
      />
      <SettingRow
        title={t('data.vault.slots')}
        control={
          <span style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
            {!vaultStatus || vaultStatus.slotKinds.length === 0
              ? t('data.vault.slotsNone')
              : vaultStatus.slotKinds
                  .map((kind) => {
                    const key = slotKindKey(kind)
                    return key ? t(key as never) : kind
                  })
                  .join(' · ')}
          </span>
        }
      />
    </SettingsSection>
  )

  const profileStatus = profile.data

  const profileSection = (
    <SettingsSection
      title={t('data.vault.sealingTitle')}
      description={t('data.vault.sealingDescription')}
      extra={
        <Button
          size="small"
          icon={<RiRefreshLine size={13} />}
          loading={profile.loading}
          onClick={profile.reload}
        >
          {t('data.vault.profileRefresh')}
        </Button>
      }
    >
      <SettingRow
        title={t('data.vault.sealOnLockTitle')}
        description={t('data.vault.sealOnLockDescription')}
        control={
          <Switch
            checked={sealOnLock}
            loading={sealOnLockBusy}
            onChange={(checked) => void handleSealOnLockChange(checked)}
          />
        }
      />
      <SettingRow
        title={t('data.vault.profileMode')}
        control={
          <Tag
            color={profileModeColor(profileStatus?.mode)}
            style={{ marginInlineEnd: 0 }}
          >
            {profileStatus ? t(profileModeKey(profileStatus.mode) as never) : '—'}
          </Tag>
        }
      />
      {profileStatus?.lastError ? (
        <div style={{ padding: '12px 16px' }}>
          <Alert
            type="warning"
            showIcon
            title={t('data.vault.profileErrorTitle')}
            description={profileStatus.lastError}
          />
        </div>
      ) : null}
      <DataFailureAlert
        failure={profile.failure}
        onRetry={profile.failure ? profile.reload : undefined}
      />
    </SettingsSection>
  )

  const initializeSection = (
    <SettingsSection
      title={t('data.vault.initializeTitle')}
      description={t('data.vault.initializeDescription')}
    >
      <div
        style={{
          padding: '16px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          maxWidth: 460
        }}
      >
        <label
          htmlFor="data-vault-passphrase"
          style={{ fontSize: 12.5, fontWeight: 500, color: token.colorText }}
        >
          {t('data.vault.passphrase')}
        </label>
        <Input.Password
          id="data-vault-passphrase"
          value={passphrase}
          autoComplete="new-password"
          placeholder={t('data.vault.passphrasePlaceholder', {
            count: String(MIN_PASSPHRASE_LENGTH)
          })}
          onChange={(event) => setPassphrase(event.target.value)}
        />
        {passphraseTooShort && (
          <span style={{ fontSize: 11.5, color: token.colorError }}>
            {t('data.vault.passphraseTooShort', { count: String(MIN_PASSPHRASE_LENGTH) })}
          </span>
        )}
        <label
          htmlFor="data-vault-passphrase-confirm"
          style={{ fontSize: 12.5, fontWeight: 500, color: token.colorText, marginTop: 2 }}
        >
          {t('data.vault.passphraseConfirm')}
        </label>
        <Input.Password
          id="data-vault-passphrase-confirm"
          value={passphraseConfirm}
          autoComplete="new-password"
          placeholder={t('data.vault.passphraseConfirmPlaceholder')}
          onChange={(event) => setPassphraseConfirm(event.target.value)}
        />
        {passphraseMismatch && (
          <span style={{ fontSize: 11.5, color: token.colorError }}>
            {t('data.vault.passphraseMismatch')}
          </span>
        )}
        <div style={{ marginTop: 4 }}>
          <Button
            type="primary"
            loading={initializing}
            disabled={!canInitialize}
            onClick={() => void handleInitialize()}
          >
            {initializing ? t('data.vault.initializing') : t('data.vault.initialize')}
          </Button>
        </div>
      </div>
    </SettingsSection>
  )

  const unlockSection = (
    <SettingsSection
      title={t('data.vault.unlockTitle')}
      description={t('data.vault.unlockDescription')}
    >
      <div
        style={{
          padding: '16px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          maxWidth: 460
        }}
      >
        <Segmented
          value={unlockMode}
          onChange={(value) => {
            setUnlockMode(value as UnlockMode)
            setUnlockValue('')
            setActionFailure(null)
          }}
          options={[
            { value: 'passphrase', label: t('data.vault.factorPassphrase') },
            { value: 'recovery-code', label: t('data.vault.factorRecovery') }
          ]}
          style={{ alignSelf: 'flex-start' }}
        />
        <label
          htmlFor="data-vault-unlock"
          style={{ fontSize: 12.5, fontWeight: 500, color: token.colorText }}
        >
          {unlockMode === 'passphrase' ? t('data.vault.passphraseLabel') : t('data.vault.recoveryLabel')}
        </label>
        <Input.Password
          id="data-vault-unlock"
          value={unlockValue}
          autoComplete={unlockMode === 'passphrase' ? 'current-password' : 'off'}
          placeholder={
            unlockMode === 'passphrase'
              ? t('data.vault.passphraseHint')
              : t('data.vault.recoveryPlaceholder')
          }
          onChange={(event) => setUnlockValue(event.target.value)}
          onPressEnter={() => void handleUnlock()}
        />
        <div style={{ marginTop: 4 }}>
          <Button
            type="primary"
            icon={<RiLockUnlockLine size={14} />}
            loading={unlocking}
            disabled={unlockValue.trim().length === 0 || unlocking}
            onClick={() => void handleUnlock()}
          >
            {unlocking ? t('data.vault.unlocking') : t('data.vault.unlock')}
          </Button>
        </div>

        {/* Fingerprint unlock: only shown when a PRF slot is enrolled and the device supports PRF. */}
        {prfSupported && prfEnrolled && prfCredentialId && (
          <div
            style={{
              marginTop: 6,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: '10px 12px',
              borderRadius: 10,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorFillQuaternary
            }}
          >
            <RiFingerprintLine size={18} style={{ color: token.colorTextSecondary }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 500, color: token.colorText }}>
                {t('data.vault.prfTitle')}
              </div>
              <div style={{ marginTop: 2, fontSize: 11.5, color: token.colorTextTertiary }}>
                {t('data.vault.prfCredentialHint', {
                  credentialId: maskCredentialId(prfCredentialId)
                })}
              </div>
            </div>
            <Button
              icon={<RiFingerprintLine size={13} />}
              loading={prfBusy}
              disabled={prfBusy}
              onClick={() => void handleUnlockWithPrf()}
            >
              {prfBusy ? t('data.vault.prfUnlocking') : t('data.vault.prfUnlock')}
            </Button>
          </div>
        )}
      </div>
    </SettingsSection>
  )

  return (
    <>
      {embedded ? (
        // The panel owns the page header; the switcher and the page actions share one row.
        <EmbeddedDataHeader toolbar={toolbar}>
          <Button
            icon={<RiRefreshLine size={14} />}
            onClick={() => {
              status.reload()
              profile.reload()
            }}
            loading={status.loading || profile.loading}
          >
            {t('data.vault.refresh')}
          </Button>
        </EmbeddedDataHeader>
      ) : (
        <SettingsPageHeader
          title={t('data.sections.vault.label')}
          description={t('data.sections.vault.description')}
          extra={
            <Button
              icon={<RiRefreshLine size={14} />}
              onClick={() => {
                status.reload()
                profile.reload()
              }}
              loading={status.loading || profile.loading}
            >
              {t('data.vault.refresh')}
            </Button>
          }
        />
      )}

      {recoveryCode && (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 14 }}
          title={t('data.vault.recoveryTitle')}
          description={
            <div style={{ marginTop: 4 }}>
              <div style={{ fontSize: 12, color: token.colorTextSecondary }}>
                {t('data.vault.recoveryDescription')}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <code
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontFamily: 'monospace',
                    fontSize: 12.5,
                    wordBreak: 'break-all',
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    background: token.colorFillQuaternary,
                    color: token.colorText
                  }}
                >
                  {recoveryCode}
                </code>
                <Button
                  size="small"
                  icon={<RiFileCopyLine size={13} />}
                  onClick={() => void handleCopyRecoveryCode()}
                >
                  {t('data.vault.recoveryCopy')}
                </Button>
              </div>
            </div>
          }
        />
      )}

      <DataFailureAlert failure={actionFailure} />
      {prfError && (
        <Alert
          type="error"
          showIcon
          closable
          style={{ marginBottom: 14 }}
          title={prfError}
          onClose={() => setPrfError(null)}
        />
      )}
      <DataFailureAlert
        failure={status.failure}
        onRetry={status.failure ? status.reload : undefined}
      />

      {status.loading && !vaultStatus ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : (
        <>
          {statusSection}
          {profileSection}
          {state === 'uninitialized' && initializeSection}
          {state === 'locked' && unlockSection}
          {state === 'unlocked' && (
            <>
              <SettingsSection>
                <SettingBlock>{t('data.vault.unlocked')}</SettingBlock>
              </SettingsSection>
              {/* Enrollment needs an unlocked vault (the live master key is wrapped into the slot).
                  Unsupported devices and devices without a PRF slot while locked never see it. */}
              {prfSupported && (
                <SettingsSection
                  icon={<RiFingerprintLine size={14} />}
                  title={t('data.vault.prfTitle')}
                  description={t('data.vault.prfDescription')}
                >
                  {prfEnrolled && prfCredentialId ? (
                    <SettingRow
                      title={t('data.vault.prfEnrolled')}
                      description={t('data.vault.prfCredentialHint', {
                        credentialId: maskCredentialId(prfCredentialId)
                      })}
                      control={
                        <Tag color="green" style={{ marginInlineEnd: 0 }}>
                          {t('data.vault.slotWebauthnPrf')}
                        </Tag>
                      }
                    />
                  ) : (
                    <SettingRow
                      title={t('data.vault.prfRegisterTitle')}
                      description={t('data.vault.prfRegisterDescription')}
                      control={
                        <Button
                          type="primary"
                          icon={<RiFingerprintLine size={14} />}
                          loading={prfBusy}
                          disabled={prfBusy}
                          onClick={() => void handleRegisterPrf()}
                        >
                          {prfBusy ? t('data.vault.prfRegistering') : t('data.vault.prfRegister')}
                        </Button>
                      }
                    />
                  )}
                </SettingsSection>
              )}
            </>
          )}
        </>
      )}
    </>
  )
}

export default VaultView
