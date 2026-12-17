/**
 * The one unlock surface shared by the lock screen, the startup splash and the Vault settings page.
 *
 * User feedback behind this component: the app lock screen and the vault were two overlapping
 * unlock experiences, and the vault form looked like a generic settings form rather than a sibling
 * of the lock screen. They are now one thing: the lock screen **is** the vault unlock. All three
 * surfaces render this panel, so the visual language (frosted card, brand emblem, typography, input
 * and status area) and the unlock behaviour cannot drift.
 *
 * Layout (per the user's follow-up): one passphrase input ("enter the passphrase set at
 * initialization"), the unlock button, and the recovery code as the action below it — clicking it
 * switches the same input into recovery-code mode (and back). Fingerprint, when enrolled, is the
 * primary action above the passphrase.
 *
 * The panel owns only the interaction: which factors exist is decided by `resolveUnlockPlan()`, and
 * the actual verification is delegated to the caller (`onVaultUnlock`), which talks to the main
 * process. The fingerprint flow is implemented once here: the PRF assertion must run inside the
 * click's user gesture, and the 32-byte output is forwarded to the caller exactly once and never
 * kept in state or logged.
 */
import React, { useCallback, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Input, theme } from '@renderer/ui'
import { RiFingerprintLine, RiLock2Line, RiShieldKeyholeLine } from '@remixicon/react'
import logo from '@renderer/assets/logo.png'
import { useTranslation } from '@renderer/i18n'
import { useTheme } from '@renderer/hooks/useTheme'
import StarLightBorder from '@renderer/components/effects/StarLightBorder'
import type { VaultUnlockFactor } from '@shared/data-platform/api'
import { PrfError, assertPrf } from '@renderer/vault/webauthn-prf'
import { prfErrorKey, type UnlockPlan } from './unlock-plan'

/** A translated failure to show inside the panel. */
export interface UnlockPanelFailure {
  readonly message: string
}

export interface UnlockPanelProps {
  /** Factors to present, from `resolveUnlockPlan()`. */
  readonly plan: UnlockPlan
  /** `overlay` = full-window frosted layer (lock screen); `inline` = card embedded in a surface. */
  readonly variant?: 'overlay' | 'inline'
  /** Emblem inside the card header: the app logo (lock screen) or a shield (vault gates). */
  readonly emblem?: 'logo' | 'shield'
  /** Heading override (the startup gate and the settings page carry their own copy). */
  readonly title?: string
  /** Description override. */
  readonly description?: string
  /** Footnote override; `null` hides it. Defaults to the lock screen privacy note on overlay. */
  readonly footnote?: string | null
  /** Submits a vault factor (passphrase, recovery code or WebAuthn PRF output). */
  readonly onVaultUnlock: (factor: VaultUnlockFactor) => Promise<UnlockPanelFailure | null>
}

type PendingKind = 'vault' | 'prf' | null
type VaultFactorMode = 'passphrase' | 'recovery-code'

const UnlockPanel: React.FC<UnlockPanelProps> = ({
  plan,
  variant = 'inline',
  emblem = 'shield',
  title,
  description,
  footnote,
  onVaultUnlock
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { effectiveTheme } = useTheme()
  const isDark = effectiveTheme === 'dark'
  const titleId = useId()

  const isOverlay = variant === 'overlay'
  const offersFingerprint = plan.prfCredentialId !== null && plan.factors.includes('fingerprint')
  const offersRecovery = plan.factors.includes('recovery-code')

  const [vaultMode, setVaultMode] = useState<VaultFactorMode>('passphrase')
  const [vaultValue, setVaultValue] = useState('')
  const [pending, setPending] = useState<PendingKind>(null)
  const [failure, setFailure] = useState<UnlockPanelFailure | null>(null)
  const passwordRef = useRef<React.ComponentRef<typeof Input.Password>>(null)

  const submitVaultFactor = useCallback(async (): Promise<void> => {
    if (pending) return
    const value = vaultValue.trim()
    if (value.length === 0) return
    setPending('vault')
    setFailure(null)
    try {
      const factor: VaultUnlockFactor =
        vaultMode === 'passphrase'
          ? { kind: 'passphrase', passphrase: vaultValue }
          : { kind: 'recovery-code', code: value }
      const next = await onVaultUnlock(factor)
      if (next) setFailure(next)
    } catch {
      setFailure({ message: t('data.errors.internal') })
    } finally {
      setPending(null)
    }
  }, [onVaultUnlock, pending, t, vaultMode, vaultValue])

  /**
   * Fingerprint unlock: the platform-authenticator assertion runs inside this click's user gesture,
   * its 32-byte PRF output is forwarded to the caller exactly once and then dropped. The output is
   * secret-equivalent: it is never put into component state, logged or persisted.
   */
  const submitFingerprint = useCallback(async (): Promise<void> => {
    const credentialId = plan.prfCredentialId
    if (!credentialId || pending) return
    setPending('prf')
    setFailure(null)
    let prfOutput: string | null = null
    try {
      const assertion = await assertPrf({ credentialId })
      prfOutput = assertion.prfOutput
      const next = await onVaultUnlock({ kind: 'webauthn-prf', credentialId, prfOutput })
      if (next) setFailure(next)
    } catch (error) {
      const code = error instanceof PrfError ? error.code : 'unknown'
      setFailure({ message: t(prfErrorKey(code) as never) })
    } finally {
      prfOutput = null
      setPending(null)
    }
  }, [onVaultUnlock, pending, plan.prfCredentialId, t])

  const busy = pending !== null
  const heading = title ?? t('shell.unlock.title')
  const subheading = description ?? t('shell.unlock.vaultPrompt')
  const footnoteText =
    footnote === undefined ? (isOverlay ? t('shell.unlock.privacyNote') : null) : footnote

  /* The card follows the lock screen's surface palette: more opaque than a typical frosted panel,
     because the application content underneath is already blurred into color blocks. */
  const surface = isDark ? 'rgba(23, 24, 28, 0.84)' : 'rgba(255, 255, 255, 0.88)'
  const borderColor = isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.08)'
  const shadow = isDark
    ? '0 36px 100px rgba(0, 0, 0, 0.62), 0 2px 10px rgba(0, 0, 0, 0.32)'
    : '0 36px 100px rgba(15, 23, 42, 0.2), 0 2px 10px rgba(15, 23, 42, 0.08)'
  const emblemBg = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.035)'

  const card = (
    <div
      className={`lock-screen-card unlock-panel-card unlock-panel-card--${variant}`}
      style={{ background: surface, borderColor, boxShadow: shadow }}
    >
      <div className="lock-screen-emblem" style={{ background: emblemBg, borderColor }}>
        {emblem === 'logo' ? (
          <img src={logo} alt="" draggable={false} />
        ) : (
          <RiShieldKeyholeLine size={26} color={token.colorTextSecondary} />
        )}
        <span
          className="lock-screen-emblem-badge"
          style={{ background: 'var(--rb-accent-blue)', boxShadow: `0 0 0 3px ${surface}` }}
        >
          <RiLock2Line size={11} color="#fff" />
        </span>
      </div>

      <div className="lock-screen-heading">
        <h2 id={titleId} style={{ color: token.colorText }}>
          {heading}
        </h2>
        <p style={{ color: token.colorTextSecondary }}>{subheading}</p>
      </div>

      <div className="unlock-panel-vault">
        {offersFingerprint ? (
          <div className="unlock-panel-prf">
            <Button
              type="text"
              block
              size="small"
              className={`unlock-panel-submit star-light-host star-light-button${pending === 'prf' ? ' is-busy' : ''}`}
              icon={<RiFingerprintLine size={16} />}
              disabled={busy && pending !== 'prf'}
              aria-busy={pending === 'prf'}
              onClick={() => void submitFingerprint()}
            >
              {pending === 'prf' && <StarLightBorder />}
              {pending === 'prf' ? t('data.vault.prfUnlocking') : t('data.vault.prfUnlock')}
            </Button>
            <div className="unlock-panel-prf-hint" style={{ color: token.colorTextTertiary }}>
              {t('data.vault.prfFallbackHint')}
            </div>
          </div>
        ) : null}

        {offersFingerprint ? (
          <div className="unlock-panel-divider" style={{ color: token.colorTextTertiary }}>
            <span>{t('shell.unlock.orUsePassphrase')}</span>
          </div>
        ) : null}

        <Input.Password
          ref={passwordRef}
          className="unlock-panel-input"
          size="large"
          value={vaultValue}
          autoFocus
          autoComplete={vaultMode === 'passphrase' ? 'current-password' : 'off'}
          placeholder={
            vaultMode === 'passphrase'
              ? t('data.vault.passphraseHint')
              : t('data.vault.recoveryPlaceholder')
          }
          disabled={busy}
          onChange={(event) => {
            setVaultValue(event.target.value)
            setFailure(null)
          }}
          onPressEnter={() => void submitVaultFactor()}
          aria-label={
            vaultMode === 'passphrase'
              ? t('data.vault.factorPassphrase')
              : t('data.vault.factorRecovery')
          }
        />

        <Button
          type="text"
          block
          size="small"
          className={`unlock-panel-submit star-light-host star-light-button${pending === 'vault' ? ' is-busy' : ''}`}
          disabled={(busy && pending !== 'vault') || vaultValue.trim().length === 0}
          aria-busy={pending === 'vault'}
          onClick={() => void submitVaultFactor()}
        >
          {pending === 'vault' && <StarLightBorder />}
          {pending === 'vault' ? t('data.vault.unlocking') : t('data.vault.unlock')}
        </Button>

        {/* Recovery is the last resort, so it sits below the main action: clicking it switches the
            one input from "passphrase set at initialization" to "recovery code" and back. */}
        {offersRecovery ? (
          <div className="unlock-panel-alt">
            <Button
              type="link"
              size="small"
              onClick={() => {
                setVaultMode(vaultMode === 'passphrase' ? 'recovery-code' : 'passphrase')
                setVaultValue('')
                setFailure(null)
              }}
            >
              {vaultMode === 'passphrase'
                ? t('shell.unlock.forgotPassphrase')
                : t('shell.unlock.usePassphraseInstead')}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="lock-screen-status" aria-live="polite">
        {failure ? (
          <span className="lock-screen-status-error" style={{ color: token.colorError }}>
            {failure.message}
          </span>
        ) : null}
      </div>

      {footnoteText ? (
        <div
          className="lock-screen-footnote"
          style={{ color: token.colorTextTertiary, borderColor }}
        >
          {footnoteText}
        </div>
      ) : null}
    </div>
  )

  if (!isOverlay) {
    return <div className="unlock-panel unlock-panel--inline">{card}</div>
  }

  return createPortal(
    <div
      className={`lock-screen-overlay lock-screen-overlay--${isDark ? 'dark' : 'light'}`}
      data-lock-screen="true"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      {/* Brand-color soft glow: the content below is already blurred into blocks, so a little
          depth keeps the whole screen from going dead black. */}
      <div
        className="lock-screen-glow"
        aria-hidden="true"
        style={{
          background: `radial-gradient(circle, color-mix(in srgb, var(--rb-accent-blue) 24%, transparent) 0%, transparent 68%)`
        }}
      />
      {card}
    </div>,
    document.body
  )
}

export default UnlockPanel
