import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Input, Segmented, theme } from 'antd'
import { RiFingerprintLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { useTheme } from '@renderer/hooks/useTheme'
import type { VaultStatusDto } from '@shared/data-platform/api'
import {
  PrfError,
  assertPrf,
  isPrfAvailable,
  shouldOfferPrf,
  type PrfErrorCode
} from '@renderer/vault/webauthn-prf'
import logo from '@renderer/assets/logo.png'

/**
 * Startup splash inside the main window (per user direction, 2026-11-20).
 *
 * Background: initialization used to show a separate loading window, then hand over to the main
 * window. The splash now lives in the main window: the main window shows first (with this page on
 * top), and once all init tasks (database / migrations / workspace / plugin prefetch) are done and
 * the first main-UI frame is ready, this page fades out to reveal the main UI.
 *
 * 2026-11-21 revision (per user direction): drop the mascot GIF, tagline (title) and progress bar;
 * the page keeps only the logo — it fades in, then floats slowly while a highlight periodically
 * sweeps across it, with sparkles around it; the background is drifting warm soft glows + a dot
 * grid + floating dust.
 * Default minimum display is 2s; only on init failure is a single error line added below the logo.
 *
 * Vault gate: when the previous run sealed the local profile (`vault-profile.bin`), the startup flow
 * waits for a vault unlock before it may open the database. The splash renders that unlock form
 * here; a successful unlock resumes initialization in the main process and the normal
 * `init-complete` event dismisses this page.
 *
 * Fingerprint (WebAuthn PRF) gate: when the renderer supports the PRF extension and the vault status
 * reports an enrolled `webauthn-prf` slot (both readable while the vault is locked), the gate offers
 * a primary fingerprint action. It runs `assertPrf()` inside the click's user gesture and forwards
 * the 32-byte output to `data-platform:vault-unlock` once; the output is never stored or logged. The
 * passphrase/recovery-code form always stays available, and the action is hidden when the device is
 * unsupported, the capability probe is still pending, or no PRF slot is enrolled.
 */
interface StartupSplashProps {
  /** Notify the root component to remove the splash once the fade-out finishes */
  onDone: () => void
}

/** Minimum splash display time: 2s by default (the full logo animation plays even if init is fast; adjust here) */
const MIN_SPLASH_MS = 2000
/** Fade-out animation duration (matches the transition in main.css) */
const LEAVE_MS = 420
/** Brief hold after completion so the fade-out transition feels natural */
const FINAL_HOLD_MS = 160

/** Translated copy of the renderer-side WebAuthn failure codes shown on the splash gate. */
const PRF_ERROR_KEYS: Record<PrfErrorCode, string> = {
  cancelled: 'shell.startup.prfCancelled',
  unsupported: 'shell.startup.prfUnsupported',
  'insecure-context': 'shell.startup.prfInsecureContext',
  // Cannot happen for an assertion, but the record keeps the mapping exhaustive.
  'already-registered': 'shell.startup.prfFailed',
  unavailable: 'shell.startup.prfUnavailable',
  unknown: 'shell.startup.prfFailed'
}

const StartupSplash: React.FC<StartupSplashProps> = ({ onDone }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { effectiveTheme } = useTheme()
  const isDark = effectiveTheme === 'dark'
  const [error, setError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const mountedAtRef = useRef(performance.now())
  const finishedRef = useRef(false)

  // ── Startup vault gate ─────────────────────────────────────────────────────────────────────
  /** True while the profile is sealed and the database may not be opened before the vault unlock. */
  const [vaultUnlockRequired, setVaultUnlockRequired] = useState(false)
  const [unlockMode, setUnlockMode] = useState<'passphrase' | 'recovery-code'>('passphrase')
  const [unlockValue, setUnlockValue] = useState('')
  const [unlocking, setUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState<string | null>(null)

  // ── Startup vault gate: fingerprint (WebAuthn PRF) ──────────────────────────────────────────
  /** Public vault status (enrollment is readable while locked); `null` until the gate read arrives. */
  const [vaultStatus, setVaultStatus] = useState<VaultStatusDto | null>(null)
  /** Renderer PRF probe: `null` while pending, and the fingerprint action stays hidden meanwhile. */
  const [prfCapability, setPrfCapability] = useState<boolean | null>(null)
  const [prfUnlocking, setPrfUnlocking] = useState(false)
  const [prfError, setPrfError] = useState<string | null>(null)

  const prfCredentialId = vaultStatus?.prf.credentialId ?? null
  const offerPrf = shouldOfferPrf(vaultStatus, prfCapability === true)

  /** Submits one vault unlock factor; on success the main process resumes initialization. */
  const handleVaultUnlock = useCallback(async (): Promise<void> => {
    const value = unlockValue.trim()
    if (value.length === 0 || unlocking) return
    setUnlocking(true)
    setUnlockError(null)
    try {
      const factor =
        unlockMode === 'passphrase'
          ? ({ kind: 'passphrase', passphrase: unlockValue } as const)
          : ({ kind: 'recovery-code', code: value } as const)
      const result = await window.api.dataPlatform.unlockVault({ factor })
      if (result.ok) return
      if (result.code === 'invalid-factor') {
        setUnlockError(t('shell.startup.vaultUnlockFailed'))
      } else if (result.code === 'io-error') {
        setUnlockError(t('data.errors.ioError'))
      } else {
        setUnlockError(t('data.errors.internal'))
      }
    } catch {
      setUnlockError(t('data.errors.internal'))
    } finally {
      setUnlocking(false)
    }
  }, [t, unlockMode, unlockValue, unlocking])

  /**
   * Fingerprint unlock: runs the platform-authenticator assertion inside this click's user gesture,
   * forwards the 32-byte PRF output to the main process exactly once and then drops the reference.
   *
   * The PRF output is secret-equivalent: it is never put into component state, logged or persisted.
   * On success the main process opens the profile and resumes initialization, and the normal
   * `init-complete` flow dismisses the splash. On cancel/unsupported/wrong factor the translated
   * inline error is shown and the passphrase/recovery-code form stays available.
   */
  const handlePrfUnlock = useCallback(async (): Promise<void> => {
    if (!offerPrf || !prfCredentialId || prfUnlocking) return
    setPrfUnlocking(true)
    setPrfError(null)
    let prfOutput: string | null = null
    try {
      // Same rule as the Vault page: the assertion must run inside the click's user gesture.
      const assertion = await assertPrf({ credentialId: prfCredentialId })
      prfOutput = assertion.prfOutput
      const result = await window.api.dataPlatform.unlockVault({
        factor: {
          kind: 'webauthn-prf',
          credentialId: prfCredentialId,
          prfOutput
        }
      })
      if (result.ok) return
      if (result.code === 'invalid-factor') {
        setPrfError(t('shell.startup.prfInvalidFactor'))
      } else if (result.code === 'io-error') {
        setPrfError(t('data.errors.ioError'))
      } else {
        setPrfError(t('data.errors.internal'))
      }
    } catch (caught) {
      const code: PrfErrorCode = caught instanceof PrfError ? caught.code : 'unknown'
      setPrfError(t(PRF_ERROR_KEYS[code] as never))
    } finally {
      // Clear the local reference as soon as the factor has been handed off. Nothing else holds it.
      prfOutput = null
      setPrfUnlocking(false)
    }
  }, [offerPrf, prfCredentialId, prfUnlocking, t])

  /** Splash palette follows the app theme: cream base + warm gold sparks in light, dark base + brighter gold in dark */
  const splashVars = useMemo(
    () =>
      ({
        '--startup-bg': token.colorBgLayout,
        '--startup-error': token.colorError,
        '--startup-glow': isDark ? 'rgba(255, 241, 216, 0.22)' : 'rgba(214, 150, 40, 0.16)',
        '--startup-spark': isDark ? '#ffd88a' : '#d9a01f',
        '--startup-spark-glow': isDark ? 'rgba(255, 200, 110, 0.65)' : 'rgba(217, 160, 31, 0.5)',
        '--startup-shadow': isDark ? 'rgba(0, 0, 0, 0.6)' : 'rgba(28, 24, 18, 0.22)',
        '--startup-logo-ring': isDark ? 'rgba(255, 236, 196, 0.16)' : 'rgba(28, 24, 18, 0.06)',
        // Background: three soft glow blobs (gold / brand red / warm white) + a dot grid
        '--startup-orb-a': isDark ? 'rgba(255, 178, 92, 0.24)' : 'rgba(246, 198, 118, 0.45)',
        '--startup-orb-b': isDark ? 'rgba(206, 72, 60, 0.22)' : 'rgba(228, 124, 108, 0.3)',
        '--startup-orb-c': isDark ? 'rgba(255, 240, 214, 0.1)' : 'rgba(255, 253, 247, 0.9)',
        '--startup-dot': isDark ? 'rgba(255, 236, 196, 0.07)' : 'rgba(28, 24, 18, 0.055)',
        '--startup-mote': isDark ? 'rgba(255, 220, 160, 0.9)' : 'rgba(198, 140, 48, 0.6)',
        '--startup-mote-glow': isDark ? 'rgba(255, 200, 110, 0.5)' : 'rgba(198, 140, 48, 0.35)'
      }) as React.CSSProperties,
    [token, isDark]
  )

  const finish = useCallback(() => {
    if (finishedRef.current) return
    finishedRef.current = true
    const elapsed = performance.now() - mountedAtRef.current
    const wait = Math.max(0, MIN_SPLASH_MS - elapsed) + FINAL_HOLD_MS
    window.setTimeout(() => {
      setLeaving(true)
      window.setTimeout(onDone, LEAVE_MS)
    }, wait)
  }, [onDone])

  useEffect(() => {
    const loading = window.loading
    if (!loading) {
      onDone()
      return
    }
    let disposed = false
    const offComplete = loading.onInitComplete(() => {
      if (!disposed) finish()
    })
    const offError = loading.onInitError((message) => {
      if (!disposed) setError(message)
    })
    // The main process pauses before opening the database when the profile is sealed; it pushes
    // this once the pause is in effect (the snapshot below covers a late-mounting splash).
    const offVaultGate = loading.onVaultUnlockRequired(() => {
      if (!disposed) setVaultUnlockRequired(true)
    })
    // The splash may mount after init started (or even after it finished in rare cases): take one snapshot first
    void loading
      .getInitState()
      .then((snapshot) => {
        if (disposed) return
        if (snapshot.error) {
          setError(snapshot.error)
          return
        }
        if (snapshot.vaultUnlockRequired) setVaultUnlockRequired(true)
        if (snapshot.complete) finish()
      })
      .catch(() => {})
    return () => {
      disposed = true
      offComplete?.()
      offError?.()
      offVaultGate?.()
    }
  }, [finish, onDone])

  // Capability probe only (never an unlock attempt). It runs independently of the gate and of the
  // passphrase form: while the async probe is pending `prfCapability` stays `null`, which keeps the
  // fingerprint action hidden without blocking the passphrase/recovery-code unlock in any way.
  useEffect(() => {
    let disposed = false
    void isPrfAvailable()
      .then((available) => {
        if (!disposed) setPrfCapability(available)
      })
      .catch(() => {
        if (!disposed) setPrfCapability(false)
      })
    return () => {
      disposed = true
    }
  }, [])

  // PRF enrollment is public vault state, readable while the vault is locked. Read it once the gate
  // appears; a failed read only hides the fingerprint action, so the passphrase form still works.
  useEffect(() => {
    if (!vaultUnlockRequired) return
    let disposed = false
    void window.api.dataPlatform
      .getVaultStatus()
      .then((result) => {
        if (!disposed && result.ok) setVaultStatus(result.data)
      })
      .catch(() => {})
    return () => {
      disposed = true
    }
  }, [vaultUnlockRequired])

  return (
    <div
      className={`startup-splash${leaving ? ' is-leaving' : ''}`}
      style={splashVars}
      role="status"
      aria-live="polite"
      aria-busy={!error}
      aria-label={t('shell.startup.preparing')}
    >
      <div className="startup-splash-bg" aria-hidden="true">
        <span className="startup-splash-orb startup-splash-orb-a" />
        <span className="startup-splash-orb startup-splash-orb-b" />
        <span className="startup-splash-orb startup-splash-orb-c" />
        <span className="startup-splash-grid" />
        <span className="startup-splash-mote startup-splash-mote-a" />
        <span className="startup-splash-mote startup-splash-mote-b" />
        <span className="startup-splash-mote startup-splash-mote-c" />
        <span className="startup-splash-mote startup-splash-mote-d" />
        <span className="startup-splash-mote startup-splash-mote-e" />
      </div>
      <div className="startup-splash-inner">
        <div className="startup-splash-logo">
          <span className="startup-splash-logo-glow" aria-hidden="true" />
          <div className="startup-splash-logo-float">
            <div
              className={`startup-splash-logo-frame${error ? ' is-error' : ''}`}
              aria-hidden="true"
            >
              <img src={logo} alt="" draggable={false} />
              <span className="startup-splash-logo-sheen" />
            </div>
            <span className="startup-splash-spark startup-splash-spark-a" aria-hidden="true" />
            <span className="startup-splash-spark startup-splash-spark-b" aria-hidden="true" />
            <span className="startup-splash-spark startup-splash-spark-c" aria-hidden="true" />
          </div>
        </div>
        {vaultUnlockRequired && !error ? (
          <div
            style={{
              position: 'relative',
              zIndex: 1,
              marginTop: 26,
              width: 'min(420px, calc(100vw - 48px))',
              padding: '18px 20px',
              borderRadius: 14,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgElevated,
              boxShadow: `0 12px 32px ${token.colorBgMask ?? 'rgba(0,0,0,0.18)'}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              textAlign: 'start'
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600, color: token.colorText }}>
              {t('shell.startup.vaultUnlockTitle')}
            </div>
            <div style={{ fontSize: 12.5, color: token.colorTextSecondary }}>
              {t('shell.startup.vaultUnlockDescription')}
            </div>
            {/* Fingerprint action: shown only for a PRF-capable client with an enrolled slot. */}
            {offerPrf && prfCredentialId ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Button
                  type="primary"
                  block
                  icon={<RiFingerprintLine size={14} />}
                  loading={prfUnlocking}
                  disabled={prfUnlocking || unlocking}
                  onClick={() => void handlePrfUnlock()}
                >
                  {prfUnlocking ? t('shell.startup.prfUnlocking') : t('shell.startup.prfUnlock')}
                </Button>
                <div style={{ fontSize: 11.5, color: token.colorTextTertiary }}>
                  {t('shell.startup.prfFallbackHint')}
                </div>
                {prfError ? (
                  <div style={{ fontSize: 12, color: token.colorError }}>{prfError}</div>
                ) : null}
              </div>
            ) : null}
            <Segmented
              value={unlockMode}
              onChange={(value) => {
                setUnlockMode(value as 'passphrase' | 'recovery-code')
                setUnlockValue('')
                setUnlockError(null)
              }}
              options={[
                { value: 'passphrase', label: t('data.vault.factorPassphrase') },
                { value: 'recovery-code', label: t('data.vault.factorRecovery') }
              ]}
              style={{ alignSelf: 'flex-start' }}
            />
            <Input.Password
              value={unlockValue}
              autoFocus
              autoComplete={unlockMode === 'passphrase' ? 'current-password' : 'off'}
              placeholder={
                unlockMode === 'passphrase'
                  ? t('data.vault.passphraseHint')
                  : t('data.vault.recoveryPlaceholder')
              }
              onChange={(event) => {
                setUnlockValue(event.target.value)
                setUnlockError(null)
              }}
              onPressEnter={() => void handleVaultUnlock()}
            />
            {unlockError ? (
              <div style={{ fontSize: 12, color: token.colorError }}>{unlockError}</div>
            ) : null}
            <div>
              <Button
                type="primary"
                block
                loading={unlocking}
                disabled={unlocking || unlockValue.trim().length === 0}
                onClick={() => void handleVaultUnlock()}
              >
                {unlocking ? t('data.vault.unlocking') : t('data.vault.unlock')}
              </Button>
            </div>
          </div>
        ) : null}
        {error ? <div className="startup-splash-error">{error}</div> : null}
      </div>
    </div>
  )
}

export default StartupSplash
