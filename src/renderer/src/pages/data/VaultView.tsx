/**
 * Vault section of Settings -> System data.
 *
 * After the lock screen / vault merge this is a **management surface**, not a second unlock
 * screen. Unlocking happens through the merged gate (the lock screen, or the startup splash when
 * the app lock is disabled); this page owns the long-lived settings:
 *
 * - vault state / format version / enrolled factors;
 * - initialization and the one-time recovery code;
 * - fingerprint (WebAuthn PRF) enrollment;
 * - seal-on-lock and the at-rest profile state / last error;
 * - an explicit "Lock now" action that raises the merged lock screen.
 *
 * The only unlock UI it keeps is the shared `UnlockPanel`, rendered inline **only while the vault
 * is actually locked** (a rare state: normal use leaves it unlocked, and startup is covered by the
 * splash/lock gate). It is the same component as the lock screen, so the two cannot drift; the
 * duplicate passphrase/fingerprint forms that used to live here are gone.
 *
 * ## Fingerprint (WebAuthn PRF)
 *
 * PRF capability is a renderer concern (`isPrfAvailable()`); enrollment state comes from the public
 * `VaultStatusDto.prf` fields, so the page can decide what to show while the vault is still locked.
 * Enrollment needs an unlocked vault (the live master key is wrapped into the slot): one user
 * gesture runs `createPrfCredential()` and forwards the credential id + 32-byte PRF output to
 * `data-platform:vault:enroll-prf`. The output is used once by the main process and is never
 * stored in component state, logged or persisted.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, App, Button, Input, Modal, Skeleton, Switch, Tag, Tooltip, theme } from '@renderer/ui'
import {
  RiFileCopyLine,
  RiFingerprintLine,
  RiLock2Line,
  RiLockLine,
  RiLockPasswordLine,
  RiLockUnlockLine,
  RiRefreshLine,
  RiShieldKeyholeLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { useTheme } from '@renderer/hooks/useTheme'
import type {
  DataPlatformFailure,
  VaultEscrowStatusDto,
  VaultUnlockFactor
} from '@shared/data-platform/api'
import {
  SettingBlock,
  SettingRow,
  SettingsPageHeader,
  SettingsSection
} from '@renderer/components/system/settings/SettingsUI'
import UnlockPanel, {
  type UnlockPanelFailure
} from '@renderer/components/system/UnlockPanel'
import { resolveUnlockPlan, prfErrorKey, vaultUnlockFailureKey } from '@renderer/components/system/unlock-plan'
import { requestLock, useLockScreenState } from '@renderer/components/system/lock-screen-state'
import LockScreenSettings from '@renderer/components/system/LockScreenSettings'
import { useUnlockContext } from '@renderer/components/system/useUnlockContext'
import { notifyVaultStatusChanged } from '@renderer/events/vault-status'
import {
  PrfError,
  createPrfCredential,
  isPrfAvailable,
  type PrfErrorCode
} from '@renderer/vault/webauthn-prf'
import { DataFailureAlert } from './DataFailureAlert'
import EmbeddedDataHeader from './EmbeddedDataHeader'
import { failureFromError } from './errors'
import { useDataResource } from './useDataResource'
import { slotKindKey, vaultStateKey } from './vaultLabels'

/** Minimum passphrase length the setup form asks for (the core only rejects empty input). */
const MIN_PASSPHRASE_LENGTH = 8

/** Account name shown by the platform authenticator when the vault credential is registered. */
const PRF_USER_NAME = 'RytenBench vault'

type PrfState = 'checking' | 'available' | 'unavailable'

/**
 * Masks the opaque credential id for display. The id is not secret, but it is long and noisy; only
 * enough characters to recognize the enrolled device are shown.
 */
function maskCredentialId(credentialId: string): string {
  if (credentialId.length <= 12) return '••••••'
  return `${credentialId.slice(0, 6)}…${credentialId.slice(-4)}`
}

/**
 * Inline vault gate for the rare "vault is locked while the user is in settings" state.
 *
 * It is deliberately the same `UnlockPanel` the lock screen and the startup splash render, driven
 * by the same `resolveUnlockPlan()` decision: this is the merged gate shown in context, not a
 * bespoke unlock form.
 */
const VaultUnlockGate: React.FC<{ onUnlocked: () => void }> = ({ onUnlocked }) => {
  const { t } = useTranslation()
  const { vaultStatus, prfAvailable } = useUnlockContext(true)

  const plan = useMemo(
    () => resolveUnlockPlan({ vaultStatus, prfAvailable }),
    [prfAvailable, vaultStatus]
  )

  const handleVaultUnlock = useCallback(
    async (factor: VaultUnlockFactor): Promise<UnlockPanelFailure | null> => {
      try {
        const result = await window.api.dataPlatform.unlockVault({ factor })
        if (!result.ok) return { message: t(vaultUnlockFailureKey(result.code) as never) }
        notifyVaultStatusChanged()
        onUnlocked()
        return null
      } catch {
        return { message: t('data.errors.internal') }
      }
    },
    [onUnlocked, t]
  )

  return (
    <div className="vault-panel-gate">
      <UnlockPanel
        variant="inline"
        emblem="shield"
        plan={plan}
        title={t('data.vault.gateTitle')}
        description={t('data.vault.gateDescription')}
        footnote={null}
        onVaultUnlock={handleVaultUnlock}
      />
    </div>
  )
}

const VaultView: React.FC<{
  /** Rendered inside the System data panel: the panel owns the page header and tabs. */
  embedded?: boolean
  /** Panel-owned leading control of the toolbar row (the section switcher). */
  toolbar?: React.ReactNode
  /**
   * Render the refresh action. The pristine System data panel renders the vault as the panel's
   * only content and hides the whole toolbar row, so it passes `false`.
   */
  showRefresh?: boolean
}> = ({ embedded = false, toolbar, showRefresh = true }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { effectiveTheme } = useTheme()
  const isDark = effectiveTheme === 'dark'
  const { message } = App.useApp()

  const status = useDataResource(useCallback(() => window.api.dataPlatform.getVaultStatus(), []))

  /**
   * At-rest profile state. Separate from the key state above: while the app is locked the vault
   * stays unlocked in memory (so the lock screen can reopen the profile) but the container is the
   * only copy on disk.
   */
  const profile = useDataResource(
    useCallback(() => window.api.dataPlatform.getProfileVaultStatus(), [])
  )

  /** The app lock screen is the merged unlock gate; "Lock now" simply raises it. */
  const lockState = useLockScreenState()

  // The lock lifecycle seals/opens the profile: refresh both snapshots when the screen is released
  // so the sealing section does not keep showing the pre-lock "sealed" state.
  const wasLockedRef = useRef(lockState.locked)
  useEffect(() => {
    if (wasLockedRef.current && !lockState.locked) {
      status.reload()
      profile.reload()
    }
    wasLockedRef.current = lockState.locked
  }, [lockState.locked, profile.reload, status.reload])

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

  // Renderer capability probe only (never an unlock attempt); enrollment needs it.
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

  // ── Initialize dialog ──────────────────────────────────────────────────────────────────────
  const [initializeOpen, setInitializeOpen] = useState(false)
  const [initializeFailure, setInitializeFailure] = useState<DataPlatformFailure | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [passphraseConfirm, setPassphraseConfirm] = useState('')
  const [initializing, setInitializing] = useState(false)
  /** One-time recovery code; shown in its own dialog because it cannot be retrieved again. */
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  /** A created vault waits for the setup dialog's close animation before the code dialog opens. */
  const [recoveryPending, setRecoveryPending] = useState(false)

  // ── Restore from the account (second-machine path) ──────────────────────────────────────────
  /** Account escrow availability; read only while the local vault is uninitialized. */
  const [escrowStatus, setEscrowStatus] = useState<VaultEscrowStatusDto | null>(null)
  const [accountPassword, setAccountPassword] = useState('')
  const [restorePassphrase, setRestorePassphrase] = useState('')
  const [restorePassphraseConfirm, setRestorePassphraseConfirm] = useState('')
  const [restoring, setRestoring] = useState(false)

  const [actionFailure, setActionFailure] = useState<DataPlatformFailure | null>(null)
  const [locking, setLocking] = useState(false)

  // ── Fingerprint (WebAuthn PRF) enrollment ───────────────────────────────────────────────────
  /** One in-flight platform-authenticator prompt; avoids double prompts. */
  const [prfBusy, setPrfBusy] = useState(false)
  /** Translated renderer-side WebAuthn failure (cancel, unsupported, …). */
  const [prfError, setPrfError] = useState<string | null>(null)

  const vaultStatus = status.data
  const state = vaultStatus?.state
  /** A vault file exists (locked or unlocked): it can serve as the unlock factor for the lock screen. */
  const vaultInitialized = vaultStatus?.initialized === true
  /**
   * A data key provisioned by the OS keystore (no passphrase vault yet). Backups and sync already
   * work; this state only offers the optional passphrase/lock upgrade.
   */
  const deviceProtected = state === 'unlocked' && vaultStatus?.initialized === false
  const lockAvailable = lockState.enabled && vaultInitialized

  /**
   * Account escrow state.
   *
   * Read on every vault-state change, not only while uninitialized: the same response reports
   * whether the local data key matches the account record (`keyMatches`), which is the only place
   * a cross-device identity conflict becomes visible. A pristine build has no transport and answers
   * `unsupported`, which leaves both the restore form and the conflict alert hidden.
   */
  useEffect(() => {
    let cancelled = false
    void window.api.dataPlatform
      .getVaultEscrowStatus()
      .then((result) => {
        if (!cancelled) setEscrowStatus(result.ok ? result.data : null)
      })
      .catch(() => {
        if (!cancelled) setEscrowStatus(null)
      })
    return (): void => {
      cancelled = true
    }
  }, [vaultStatus])

  const restorePassphraseTooShort =
    restorePassphrase.length > 0 && restorePassphrase.length < MIN_PASSPHRASE_LENGTH
  const restorePassphraseMismatch =
    restorePassphraseConfirm.length > 0 && restorePassphrase !== restorePassphraseConfirm
  const canRestore =
    escrowStatus?.available === true &&
    accountPassword.length > 0 &&
    restorePassphrase.length >= MIN_PASSPHRASE_LENGTH &&
    restorePassphrase === restorePassphraseConfirm &&
    !restoring

  // The main process cannot probe the authenticator, so its `available` flag stays false; the
  // renderer's capability probe is combined with it here.
  const prfSupported = prfState === 'available' || vaultStatus?.prf.available === true
  const prfEnrolled = vaultStatus?.prf.enrolled === true
  const prfCredentialId = vaultStatus?.prf.credentialId ?? null

  const passphraseTooShort = passphrase.length > 0 && passphrase.length < MIN_PASSPHRASE_LENGTH
  const passphraseMismatch = passphraseConfirm.length > 0 && passphrase !== passphraseConfirm
  const canInitialize =
    passphrase.length >= MIN_PASSPHRASE_LENGTH &&
    passphrase === passphraseConfirm &&
    !initializing

  const handleInitialize = useCallback(async (): Promise<void> => {
    if (!canInitialize) return
    setInitializing(true)
    setInitializeFailure(null)
    try {
      const result = await window.api.dataPlatform.initializeVault({ passphrase })
      if (result.ok) {
        setPassphrase('')
        setPassphraseConfirm('')
        // The setup dialog closes first; the recovery code dialog opens from `afterOpenChange`, so
        // the two never overlap during the closing animation.
        setInitializeOpen(false)
        setRecoveryCode(result.data.recoveryCode)
        setRecoveryPending(true)
        message.success(t('data.vault.initialized'))
        status.reload()
        profile.reload()
        notifyVaultStatusChanged()
      } else {
        setInitializeFailure(result)
      }
    } catch (error) {
      setInitializeFailure(failureFromError(error))
    } finally {
      setInitializing(false)
    }
  }, [canInitialize, message, passphrase, profile, status, t])

  /**
   * Second-machine restore: the main process fetches the account's escrow record, opens it with the
   * account password and creates a local vault over the same master key. The account password is
   * forwarded once and is not stored anywhere in the renderer.
   */
  const handleRestoreFromAccount = useCallback(async (): Promise<void> => {
    if (!canRestore) return
    setRestoring(true)
    setActionFailure(null)
    try {
      const result = await window.api.dataPlatform.restoreVaultFromAccount({
        accountPassword,
        newPassphrase: restorePassphrase
      })
      if (result.ok) {
        setRecoveryCode(result.data.recoveryCode)
        setRecoveryOpen(true)
        setAccountPassword('')
        setRestorePassphrase('')
        setRestorePassphraseConfirm('')
        message.success(t('data.vault.restored'))
        status.reload()
        profile.reload()
        notifyVaultStatusChanged()
      } else {
        setActionFailure(result)
      }
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setRestoring(false)
    }
  }, [
    accountPassword,
    canRestore,
    message,
    profile,
    restorePassphrase,
    status,
    t
  ])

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
      const code: PrfErrorCode = error instanceof PrfError ? error.code : 'unknown'
      setPrfError(t(prfErrorKey(code) as never))
    } finally {
      setPrfBusy(false)
    }
  }, [message, prfBusy, status, t])

  const handleCopyRecoveryCode = useCallback(async (): Promise<void> => {
    if (!recoveryCode) return
    try {
      await navigator.clipboard.writeText(recoveryCode)
      message.success(t('data.vault.recoveryCopied'))
    } catch {
      message.error(t('data.common.copyFailed'))
    }
  }, [message, recoveryCode, t])

  /** Opens the setup dialog with a clean form; a previous failed attempt must not leak into it. */
  const openInitialize = useCallback((): void => {
    setInitializeFailure(null)
    setRecoveryPending(false)
    setPassphrase('')
    setPassphraseConfirm('')
    setInitializeOpen(true)
  }, [])

  const closeInitialize = useCallback((): void => {
    if (initializing) return
    setInitializeOpen(false)
  }, [initializing])

  /**
   * Acknowledges the one-time recovery code. Closing clears it from component state: there is no
   * second copy on this machine, so nothing may keep it around after the dialog is dismissed.
   */
  const closeRecovery = useCallback((): void => {
    setRecoveryOpen(false)
    setRecoveryCode(null)
    setRecoveryPending(false)
  }, [])

  /**
   * Raises the merged unlock gate. The main process seals the local profile before showing the lock
   * screen (when the vault is initialized and seal-on-lock is on), and unlocking happens there.
   */
  const handleLockNow = useCallback(async (): Promise<void> => {
    if (!lockAvailable || locking) return
    setLocking(true)
    setActionFailure(null)
    try {
      await requestLock()
    } catch (error) {
      setActionFailure(failureFromError(error))
    } finally {
      setLocking(false)
    }
  }, [lockAvailable, locking])

  const profileStatus = profile.data

  /** Lock-screen visual tokens for the management cards (the page must look like a sibling of it). */
  const vaultVars = useMemo(
    () =>
      ({
        '--vault-accent': 'var(--rb-accent-blue)',
        '--vault-accent-soft': isDark
          ? 'rgba(255, 255, 255, 0.06)'
          : 'rgba(15, 23, 42, 0.035)',
        '--vault-card': isDark ? 'rgba(23, 24, 28, 0.72)' : 'rgba(255, 255, 255, 0.82)',
        '--vault-card-head': isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(15, 23, 42, 0.022)',
        '--vault-hairline': token.colorBorderSecondary,
        '--vault-text': token.colorText,
        '--vault-text-2': token.colorTextSecondary,
        '--vault-text-3': token.colorTextTertiary,
        '--vault-error': token.colorError,
        '--vault-glow': isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(15, 23, 42, 0.045)'
      }) as React.CSSProperties,
    [isDark, token]
  )

  const mergedGateNote = (
    <SettingsSection title={t('data.vault.mergedGateTitle')}>
      <SettingBlock>{t('data.vault.mergedGateDescription')}</SettingBlock>
    </SettingsSection>
  )

  const sealingSection = (
    <SettingsSection
      title={t('data.vault.sealingTitle')}
      description={t('data.vault.sealingDescription')}
      extra={
        <Tooltip title={t('data.vault.profileRefresh')}>
          <Button
            size="small"
            icon={<RiRefreshLine size={13} />}
            aria-label={t('data.vault.profileRefresh')}
            loading={profile.loading}
            onClick={profile.reload}
          />
        </Tooltip>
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
      {profileStatus?.lastError ? (
        <div className="vault-panel-alert">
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

  /**
   * Vault setup dialog.
   *
   * The setup form used to be an always-visible section, which made the page read like a form even
   * after the vault existed. It is now a dialog opened by the hero action ("Set passphrase"), and
   * the one-time recovery code gets its own dialog afterwards so it cannot be skipped by accident.
   */
  const initializeDialog = (
    <Modal
      open={initializeOpen}
      title={t('data.vault.initializeTitle')}
      onCancel={closeInitialize}
      afterOpenChange={(open) => {
        if (open || !recoveryPending) return
        setRecoveryPending(false)
        setRecoveryOpen(true)
      }}
      footer={[
        <Button key="cancel" onClick={closeInitialize} disabled={initializing}>
          {t('data.common.cancel')}
        </Button>,
        <Button
          key="create"
          type="primary"
          loading={initializing}
          disabled={!canInitialize}
          onClick={() => void handleInitialize()}
        >
          {initializing ? t('data.vault.initializing') : t('data.vault.initialize')}
        </Button>
      ]}
      width={520}
      destroyOnHidden
      maskClosable={!initializing}
    >
      <div style={vaultVars}>
        <p className="vault-form-intro">{t('data.vault.initializeDescription')}</p>
        <div className="vault-form" style={{ maxWidth: 'none', padding: 0 }}>
          <label htmlFor="data-vault-passphrase" className="vault-form-label">
            {t('data.vault.passphrase')}
          </label>
          <Input.Password
            id="data-vault-passphrase"
            value={passphrase}
            autoComplete="new-password"
            autoFocus
            placeholder={t('data.vault.passphrasePlaceholder', {
              count: String(MIN_PASSPHRASE_LENGTH)
            })}
            onChange={(event) => setPassphrase(event.target.value)}
          />
          {passphraseTooShort && (
            <span className="vault-form-error">
              {t('data.vault.passphraseTooShort', { count: String(MIN_PASSPHRASE_LENGTH) })}
            </span>
          )}
          <label htmlFor="data-vault-passphrase-confirm" className="vault-form-label">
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
            <span className="vault-form-error">{t('data.vault.passphraseMismatch')}</span>
          )}
          <DataFailureAlert failure={initializeFailure} />
        </div>
      </div>
    </Modal>
  )

  /** One-time recovery code: the only copy is this dialog, so it stays until acknowledged. */
  const recoveryDialog = (
    <Modal
      open={recoveryOpen && recoveryCode !== null}
      title={t('data.vault.recoveryTitle')}
      width={520}
      closable={false}
      maskClosable={false}
      keyboard={false}
      footer={[
        <Button
          key="copy"
          icon={<RiFileCopyLine size={13} />}
          onClick={() => void handleCopyRecoveryCode()}
        >
          {t('data.vault.recoveryCopy')}
        </Button>,
        <Button key="done" type="primary" onClick={closeRecovery}>
          {t('data.vault.recoveryDone')}
        </Button>
      ]}
    >
      <div style={vaultVars}>
        <p className="vault-form-intro">{t('data.vault.recoveryDescription')}</p>
        <code className="vault-recovery-code">{recoveryCode}</code>
      </div>
    </Modal>
  )

  /**
   * Restore-from-account form (second computer). Shown only while the local vault is
   * uninitialized **and** the connected build exposes an account escrow transport; a pristine build
   * reports `unsupported` and the section stays hidden.
   */
  const restoreSection = (
    <SettingsSection
      title={t('data.vault.restoreTitle')}
      description={t('data.vault.restoreDescription')}
    >
      <div className="vault-form">
        <label htmlFor="data-vault-account-password" className="vault-form-label">
          {t('data.vault.restoreAccountPassword')}
        </label>
        <Input.Password
          id="data-vault-account-password"
          value={accountPassword}
          autoComplete="current-password"
          placeholder={t('data.vault.restoreAccountPasswordPlaceholder')}
          onChange={(event) => setAccountPassword(event.target.value)}
        />
        <label htmlFor="data-vault-restore-passphrase" className="vault-form-label">
          {t('data.vault.restoreNewPassphrase')}
        </label>
        <Input.Password
          id="data-vault-restore-passphrase"
          value={restorePassphrase}
          autoComplete="new-password"
          placeholder={t('data.vault.restoreNewPassphrasePlaceholder', {
            count: String(MIN_PASSPHRASE_LENGTH)
          })}
          onChange={(event) => setRestorePassphrase(event.target.value)}
        />
        {restorePassphraseTooShort && (
          <span className="vault-form-error">
            {t('data.vault.passphraseTooShort', { count: String(MIN_PASSPHRASE_LENGTH) })}
          </span>
        )}
        <label htmlFor="data-vault-restore-passphrase-confirm" className="vault-form-label">
          {t('data.vault.restoreNewPassphraseConfirm')}
        </label>
        <Input.Password
          id="data-vault-restore-passphrase-confirm"
          value={restorePassphraseConfirm}
          autoComplete="new-password"
          placeholder={t('data.vault.restoreNewPassphraseConfirmPlaceholder')}
          onChange={(event) => setRestorePassphraseConfirm(event.target.value)}
        />
        {restorePassphraseMismatch && (
          <span className="vault-form-error">{t('data.vault.passphraseMismatch')}</span>
        )}
        <div className="vault-form-actions">
          <Button
            type="primary"
            loading={restoring}
            disabled={!canRestore}
            onClick={() => void handleRestoreFromAccount()}
          >
            {restoring ? t('data.vault.restoring') : t('data.vault.restoreAction')}
          </Button>
        </div>
      </div>
    </SettingsSection>
  )

  const enrollmentSection = (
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
  )

  const stats = (
    <div className="vault-stat-grid">
      <div className="vault-stat">
        <span className="vault-stat-label">{t('data.vault.state')}</span>
        <span className="vault-stat-value">
          {state ? t(vaultStateKey(state) as never) : '—'}
        </span>
      </div>
      <div className="vault-stat">
        <span className="vault-stat-label">{t('data.vault.version')}</span>
        <span className="vault-stat-value">{vaultStatus?.version ?? '—'}</span>
      </div>
      <div className="vault-stat vault-stat--wide">
        <span className="vault-stat-label">{t('data.vault.slots')}</span>
        <span className="vault-stat-value vault-stat-value--small">
          {!vaultStatus || vaultStatus.slotKinds.length === 0
            ? t('data.vault.slotsNone')
            : vaultStatus.slotKinds
                .map((kind) => {
                  const key = slotKindKey(kind)
                  return key ? t(key as never) : kind
                })
                .join(' · ')}
        </span>
      </div>
    </div>
  )

  const hero = (
    <div className="vault-hero">
      <span className="vault-hero-glow" aria-hidden="true" />
      <div className="vault-hero-emblem">
        <RiShieldKeyholeLine size={26} color={token.colorTextSecondary} />
        <span className="vault-hero-badge" style={{ background: 'var(--rb-accent-blue)' }}>
          {state === 'unlocked' ? (
            <RiLockUnlockLine size={11} color="#fff" />
          ) : (
            <RiLock2Line size={11} color="#fff" />
          )}
        </span>
      </div>
      <div className="vault-hero-copy">
        <div className="vault-hero-eyebrow">{t('data.vault.eyebrow')}</div>
        <h3>{t('data.sections.vault.label')}</h3>
        <p>
          {deviceProtected
            ? t('data.vault.heroDeviceProtected')
            : state === 'uninitialized'
              ? t('data.vault.heroUninitialized')
              : state === 'locked'
                ? t('data.vault.heroLocked')
                : state === 'unlocked'
                  ? t('data.vault.heroUnlocked')
                  : t('data.vault.heroUnavailable')}
        </p>
      </div>
      <div className="vault-hero-actions">
        {deviceProtected || state === 'uninitialized' ? (
          <Button
            type="primary"
            icon={<RiLockPasswordLine size={14} />}
            onClick={openInitialize}
          >
            {deviceProtected ? t('data.vault.upgradeToPassphrase') : t('data.vault.setPassphrase')}
          </Button>
        ) : (
          <>
            <Button
              icon={<RiLockLine size={14} />}
              loading={locking}
              disabled={!lockAvailable || locking || state === 'locked'}
              onClick={() => void handleLockNow()}
            >
              {locking ? t('data.vault.locking') : t('data.vault.lockNow')}
            </Button>
            {!lockAvailable ? (
              <div className="vault-hero-hint">{t('data.vault.lockNowUnavailable')}</div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )

  return (
    <div className="vault-panel" style={vaultVars}>
      {embedded ? (
        showRefresh ? (
          // The panel owns the page header; the switcher and the page actions share one row.
          <EmbeddedDataHeader toolbar={toolbar}>
            <Tooltip title={t('data.vault.refresh')}>
              <Button
                icon={<RiRefreshLine size={14} />}
                aria-label={t('data.vault.refresh')}
                onClick={() => {
                  status.reload()
                  profile.reload()
                }}
                loading={status.loading || profile.loading}
              />
            </Tooltip>
          </EmbeddedDataHeader>
        ) : null
      ) : (
        <SettingsPageHeader
          title={t('data.sections.vault.label')}
          description={t('data.sections.vault.description')}
          extra={
            showRefresh ? (
              <Tooltip title={t('data.vault.refresh')}>
                <Button
                  icon={<RiRefreshLine size={14} />}
                  aria-label={t('data.vault.refresh')}
                  onClick={() => {
                    status.reload()
                    profile.reload()
                  }}
                  loading={status.loading || profile.loading}
                />
              </Tooltip>
            ) : undefined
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
      {escrowStatus?.keyMatches === false && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 14 }}
          title={t('data.vault.keyConflictTitle')}
          description={t('data.vault.keyConflictDescription')}
        />
      )}

      {status.loading && !vaultStatus ? (
        <Skeleton active paragraph={{ rows: 5 }} />
      ) : (
        <>
          {hero}
          {stats}
          {state === 'uninitialized' && (
            <>
              {escrowStatus?.available && escrowStatus.restorable ? restoreSection : null}
            </>
          )}
          {deviceProtected && (
            <SettingsSection title={t('data.vault.deviceProtectedTitle')}>
              <SettingBlock>{t('data.vault.deviceProtectedDescription')}</SettingBlock>
            </SettingsSection>
          )}
          {state === 'locked' && (
            <>
              <VaultUnlockGate
                onUnlocked={() => {
                  message.success(t('data.vault.unlocked'))
                  status.reload()
                  profile.reload()
                }}
              />
              {sealingSection}
            </>
          )}
          {state === 'unlocked' && vaultInitialized && (
            <>
              {prfSupported ? enrollmentSection : null}
              {sealingSection}
              {mergedGateNote}
            </>
          )}
          <LockScreenSettings vaultInitialized={vaultInitialized} />
        </>
      )}

      {initializeDialog}
      {recoveryDialog}
    </div>
  )
}

export default VaultView
