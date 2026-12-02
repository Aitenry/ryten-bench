import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { theme } from 'antd'
import { useTranslation } from '@renderer/i18n'
import { useTheme } from '@renderer/hooks/useTheme'
import type { VaultUnlockFactor } from '@shared/data-platform/api'
import UnlockPanel, { type UnlockPanelFailure } from './UnlockPanel'
import { resolveUnlockPlan, vaultUnlockFailureKey } from './unlock-plan'
import { useUnlockContext } from './useUnlockContext'
import { installLockScreenBridge, useLockScreenState } from './lock-screen-state'
import { nextPaint, whenStartupReady } from '@renderer/startup-readiness'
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
 * Readiness gate (user report: "the splash flashes past and the content jumps when it disappears"):
 * the fade-out waits for `whenStartupReady()` — the shell's first painted frame plus the restored
 * route/session selection — and then for one more painted frame, so the main UI is already in its
 * final shape underneath the splash. The visible-animation minimum (`MIN_SPLASH_MS`) starts when the
 * splash is actually visible: while the lock screen covers the window the clock does not run, so the
 * animation is never reduced to a flash after unlocking. A bounded fallback keeps a stuck readiness
 * marker from holding the loading screen forever.
 *
 * Vault gate: when the previous run sealed the local profile (`vault-profile.bin`), the startup flow
 * waits for a vault unlock before it may open the database. The splash renders the **shared**
 * `UnlockPanel` (the same component as the lock screen) here: fingerprint (when enrolled and
 * supported), vault passphrase and the recovery code. A successful unlock resumes initialization in
 * the main process and the normal `init-complete` event dismisses this page.
 *
 * The app lock screen is the merged gate. When it is enabled it is the surface that asks for the
 * vault unlock, so this splash keeps its plain loading animation instead of rendering a second card
 * (the user reported seeing the passphrase asked twice). Only a profile without the app lock screen
 * uses the splash gate. After a successful splash unlock the card closes immediately, so the
 * remaining database initialization is covered by the normal loading animation.
 */
interface StartupSplashProps {
  /** Notify the root component to remove the splash once the fade-out finishes */
  onDone: () => void
}

/** Minimum visible splash time: 2s by default (the full logo animation plays even if init is fast; adjust here) */
const MIN_SPLASH_MS = 2000
/** Fade-out animation duration (matches the transition in main.css) */
const LEAVE_MS = 420
/** Brief hold after completion so the fade-out transition feels natural */
const FINAL_HOLD_MS = 160
/** Upper bound for the main-UI readiness wait (a stuck marker must not keep the splash forever) */
const READY_TIMEOUT_MS = 6000

/** Resolves after `ms`; used for the bounded readiness race. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

const StartupSplash: React.FC<StartupSplashProps> = ({ onDone }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { effectiveTheme } = useTheme()
  const isDark = effectiveTheme === 'dark'
  const [error, setError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const mountedAtRef = useRef(performance.now())
  /** When the splash animation became actually visible (the lock screen may cover it for a while). */
  const visibleSinceRef = useRef(performance.now())
  const wasCoveredRef = useRef(false)
  const finishedRef = useRef(false)
  /** `init-complete` arrived while the lock screen still covered the window: fade once it releases. */
  const pendingFinishRef = useRef(false)

  // ── Startup vault gate ─────────────────────────────────────────────────────────────────────
  /** True while the profile is sealed and the database may not be opened before the vault unlock. */
  const [vaultUnlockRequired, setVaultUnlockRequired] = useState(false)
  /** The lock screen is the merged vault gate: when it is enabled it handles the unlock itself. */
  const lockScreenState = useLockScreenState()
  const lockScreenEnabled = lockScreenState.enabled
  /** While the lock screen overlay is up the splash animation is hidden behind it. */
  const lockScreenLocked = lockScreenState.locked
  useEffect(() => installLockScreenBridge(), [])

  /** Only a profile without the app lock screen needs this splash's own gate. */
  const gateVisible = vaultUnlockRequired && !lockScreenEnabled && !error
  const { vaultStatus, prfAvailable } = useUnlockContext(gateVisible)

  /** The splash gate needs the vault factors; the shared planner decides which are offered. */
  const plan = useMemo(
    () => resolveUnlockPlan({ vaultStatus, prfAvailable }),
    [prfAvailable, vaultStatus]
  )

  /** Submits one vault unlock factor; on success the main process resumes initialization. */
  const handleVaultUnlock = useCallback(
    async (factor: VaultUnlockFactor): Promise<UnlockPanelFailure | null> => {
      try {
        const result = await window.api.dataPlatform.unlockVault({ factor })
        if (!result.ok) return { message: t(vaultUnlockFailureKey(result.code) as never) }
        // Drop the gate right away: the vault is open and initialization is resuming, so the
        // splash goes back to its plain loading animation until `init-complete` fades it out.
        setVaultUnlockRequired(false)
        return null
      } catch {
        return { message: t('data.errors.internal') }
      }
    },
    [t]
  )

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

  /**
   * Schedules the fade-out once the main UI is actually ready.
   *
   * Waits for the shell + restored selection (`whenStartupReady()`, bounded) and for one more
   * painted frame, then holds the splash for whatever remains of its visible minimum. Without this
   * the window changed route/session right after the splash disappeared (user report: "the startup
   * screen flashes past and the content jumps").
   */
  const scheduleFade = useCallback(async (): Promise<void> => {
    await Promise.race([whenStartupReady(), delay(READY_TIMEOUT_MS)])
    await nextPaint()
    const visibleSince = visibleSinceRef.current || mountedAtRef.current
    const wait = Math.max(0, MIN_SPLASH_MS - (performance.now() - visibleSince)) + FINAL_HOLD_MS
    window.setTimeout(() => {
      setLeaving(true)
      window.setTimeout(onDone, LEAVE_MS)
    }, wait)
  }, [onDone])

  const finish = useCallback(() => {
    if (finishedRef.current) return
    finishedRef.current = true
    if (lockScreenLocked) {
      // The lock screen covers the splash: keep it mounted and start the visible-minimum clock only
      // after the window is revealed, otherwise the animation is reduced to a flash.
      pendingFinishRef.current = true
      return
    }
    void scheduleFade()
  }, [lockScreenLocked, scheduleFade])

  // The lock screen release reveals the splash: restart the visible-animation clock and run a fade
  // that was waiting for the reveal.
  useEffect(() => {
    if (lockScreenLocked) {
      wasCoveredRef.current = true
      return
    }
    if (wasCoveredRef.current) {
      wasCoveredRef.current = false
      visibleSinceRef.current = performance.now()
    }
    if (pendingFinishRef.current) {
      pendingFinishRef.current = false
      void scheduleFade()
    }
  }, [lockScreenLocked, scheduleFade])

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
        {gateVisible ? (
          <div className="startup-splash-gate">
            <UnlockPanel
              variant="inline"
              emblem="shield"
              plan={plan}
              title={t('shell.startup.vaultUnlockTitle')}
              description={t('shell.startup.vaultUnlockDescription')}
              footnote={null}
              onVaultUnlock={handleVaultUnlock}
            />
          </div>
        ) : null}
        {error ? <div className="startup-splash-error">{error}</div> : null}
      </div>
    </div>
  )
}

export default StartupSplash
