import { app, BrowserWindow, powerMonitor } from 'electron'
import logger from 'electron-log'
import { activeHarnessStreams, settingsStore, streamAbortControllers } from '../context'
import { stopProfileBackupMaintenance } from '../data-platform/app/backup-maintenance-job'
import { sealProfileForLock } from '../data-platform/vault/profile-vault-runtime'
import { getVaultService } from '../data-platform/vault/runtime'
import { safeSend } from '../safe-send'
import { getMainWindow } from '../windows/window-manager'
import type { Lock, LockScreenSnapshot, LockUnlockResult } from '../types/settings'
import { DEFAULT_AUTO_LOCK_MINUTES, isAutoLockMinutes } from './constants'

/**
 * Lock-screen state machine (the main process is the **single source of truth**).
 *
 * The lock screen is implemented by the vault. When a vault exists, locking:
 *
 *  1. seals the local profile with the live vault key,
 *  2. drops the in-memory vault master key,
 *  3. and flips the screen state, so the renderer presents the shared vault unlock panel
 *     (fingerprint / passphrase / recovery code — see `components/system/UnlockPanel.tsx`).
 *
 * The legacy 6-digit app passcode (its digest, verification, throttling and settings UI) has been
 * removed: the vault factors are the only unlock. A profile without a vault has no factor to offer,
 * so the screen refuses to lock at all rather than showing a screen nobody can get past.
 *
 * The old fatal problems remain solved:
 *  - `locked` lives in the main process (reload / window recreation never reveals content);
 *  - verification runs in the main process (the vault service authenticates the factor; no secret
 *    material ever reaches the renderer);
 *  - idle auto-lock (`powerMonitor.getSystemIdleTime`), minimize/hide, and system lock/suspend lock
 *    immediately;
 *  - while locked, window-level content protection is on: screenshots/recordings/shares show a
 *    black rectangle.
 */

/** Idle check interval (second-level precision is enough; a tighter loop only wastes power) */
const IDLE_TICK_MS = 15_000
/** How long a lock waits for aborted AI turns to persist their partial output before sealing */
const STREAM_ABORT_WAIT_MS = 3000

let locked = false
let idleTimer: ReturnType<typeof setInterval> | null = null
let watcherStarted = false

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Whether a harness turn (user, scheduled task or goal follow-up) is currently running. */
function hasActiveHarnessTurn(): boolean {
  return activeHarnessStreams.size > 0
}

/**
 * Stops in-flight AI turns before the profile is sealed.
 *
 * Sealing closes the database, so a turn that is still reading/writing would fail mid-step (and a
 * close could interrupt a write). Abort the turns and wait — bounded — for the turn pipeline to
 * persist what it has, exactly like the quit path does, then let the seal close the database. This
 * is why an explicit lock (Esc / minimize / system lock) interrupts AI work cleanly instead of
 * leaving it to crash against a closed database.
 */
async function quiesceHarnessTurns(): Promise<void> {
  if (activeHarnessStreams.size === 0) return
  logger.info('[LockScreen] Aborting active AI turns before sealing the local profile')
  for (const controller of streamAbortControllers.values()) {
    try {
      controller.abort()
    } catch {
      // A controller that is already settled must not stop the lock
    }
  }
  await Promise.race([
    Promise.allSettled([...activeHarnessStreams]).then(() => undefined),
    sleep(STREAM_ABORT_WAIT_MS)
  ])
  if (activeHarnessStreams.size > 0) {
    logger.warn('[LockScreen] Some AI turns did not settle before the profile was sealed')
  }
}

/** Reads the persisted lock object (the settings file may have been hand-edited into a string/array; fall back to an empty object) */
function readLockObject(): Partial<Lock> {
  const raw = settingsStore.get('lock')
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<Lock>) : {}
}

/** Reads from disk and falls back per field (the settings file may come from an older version or have been corrupted by hand) */
function readStoredLock(): { view: boolean; autoLockMinutes: number } {
  const raw = readLockObject()
  const view = raw.view === true
  const autoLockMinutes = isAutoLockMinutes(raw.autoLockMinutes)
    ? raw.autoLockMinutes
    : DEFAULT_AUTO_LOCK_MINUTES
  return { view, autoLockMinutes }
}

/** Merge write-back (keep other fields, never overwrite the whole key) */
function writeStoredLock(patch: Partial<Lock>): void {
  const raw: Record<string, unknown> = { view: false, ...readLockObject() }
  // Older versions persisted a 6-digit passcode digest here; the vault is the only unlock now, so
  // drop that residual field whenever the section is rewritten.
  delete raw.code
  settingsStore.set('lock', { ...raw, ...patch })
}

/**
 * Reads the current vault state without unlocking anything (metadata only).
 *
 * The lock screen may only appear while a vault exists (and is locked), because the vault factors
 * are the only unlock. A failed read is treated as "uninitialized", which refuses locking.
 */
function readVaultState(): 'uninitialized' | 'locked' | 'unlocked' {
  try {
    return getVaultService(app.getPath('userData')).status.state
  } catch (error) {
    logger.debug('[LockScreen] Vault state unavailable:', error)
    return 'uninitialized'
  }
}

/** Lock screen snapshot held by the main process (the renderer gets it via `lock-screen-state` / `lock-screen-changed`) */
export function getLockScreenSnapshot(): LockScreenSnapshot {
  const lock = readStoredLock()
  return {
    enabled: lock.view,
    autoLockMinutes: lock.autoLockMinutes,
    locked: locked && lock.view
  }
}

/** The general settings channel may only see "switch + auto-lock"; no key material or unlock state */
export function getPublicLockSettings(): { view: boolean; autoLockMinutes: number } {
  const lock = readStoredLock()
  return { view: lock.view, autoLockMinutes: lock.autoLockMinutes }
}

export function isLockScreenLocked(): boolean {
  return locked
}

function broadcast(): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) {
    safeSend(win.webContents, 'lock-screen-changed', getLockScreenSnapshot())
  }
}

/**
 * Window-level content protection while locked.
 *
 * Windows uses `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`, macOS uses
 * `NSWindowSharingNone`: the window is a black rectangle in screenshots / recordings /
 * video-conference shares. Restored immediately on unlock so the user's own screenshots are
 * unaffected.
 */
function applyContentProtection(on: boolean): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  try {
    win.setContentProtection(on)
  } catch (error) {
    // Linux / older Electron may not support this: the lock screen itself still works, just without this layer
    logger.debug('[LockScreen] setContentProtection unavailable:', error)
  }
}

/**
 * Drops the in-memory vault master key after the profile has been sealed with it.
 *
 * This is what makes the lock screen a **vault gate**: the lock screen presents the vault factors,
 * and those factors must be genuinely verified by the vault service, which only happens while the
 * vault is locked. The background backup maintenance loop is stopped first (so it never observes a
 * half-locked vault); the data-platform unlock handler restarts it when the vault unlocks again.
 */
async function lockVaultForScreen(): Promise<boolean> {
  if (readVaultState() !== 'unlocked') return readVaultState() === 'locked'
  try {
    await stopProfileBackupMaintenance()
  } catch (error) {
    logger.warn('[LockScreen] Failed to stop backup maintenance before locking the vault:', error)
  }
  try {
    getVaultService(app.getPath('userData')).lock()
    logger.info('[LockScreen] Vault locked for the lock screen')
  } catch (error) {
    logger.warn('[LockScreen] Failed to lock the vault for the lock screen:', error)
    return false
  }
  return true
}

/**
 * Enters the lock screen and returns whether it actually locked.
 *
 * The screen is only shown while the vault exists and is **locked**: the renderer's unlock panel
 * asks for the vault factors, so without that precondition the screen would be a dead end.
 */
function enterLocked(reason: string): boolean {
  const lock = readStoredLock()
  if (locked) return false
  if (!lock.view) return false
  if (readVaultState() !== 'locked') {
    logger.debug('[LockScreen] Not locking: the vault is not available as the unlock factor')
    return false
  }

  locked = true
  const win = getMainWindow()
  if (win && !win.isDestroyed()) {
    // Close the devtools before locking: while open, the page DOM stays readable and the lock is useless
    try {
      win.webContents.closeDevTools()
    } catch {
      // Not open or unsupported on this platform: ignore
    }
  }
  applyContentProtection(true)
  logger.info(`[LockScreen] Locked (${reason})`)
  broadcast()
  return true
}

/** In-flight lock operation; concurrent lock triggers (idle + minimize + system) share one seal. */
let pendingLock: Promise<boolean> | null = null

/**
 * Locks the app: seals the local profile first, then locks the vault, then shows the lock screen.
 *
 * Order matters: the seal needs the live vault key, and dropping the key afterwards turns the lock
 * screen into the vault gate. The seal must complete (at least the database quiesce) before the lock
 * screen is shown, so the plaintext profile is not left open underneath the overlay. A **failed**
 * seal does not prevent locking: the controller keeps/reopens the plaintext and the vault factor
 * still unlocks the screen, so the failure is logged and surfaced in the Vault settings page
 * (`vault-profile-status`).
 */
export function lockNow(reason: string): Promise<boolean> {
  if (pendingLock) return pendingLock
  pendingLock = performLock(reason).finally(() => {
    pendingLock = null
  })
  return pendingLock
}

async function performLock(reason: string): Promise<boolean> {
  const lock = readStoredLock()
  if (locked) return false
  if (!lock.view) return false
  if (readVaultState() === 'uninitialized') {
    logger.debug('[LockScreen] Not locking: no vault exists to unlock the screen with')
    return false
  }

  // AI work must not be cut off half-way by the database close: abort it and wait briefly for the
  // partial output to be persisted before sealing.
  await quiesceHarnessTurns()

  const sealed = await sealProfileForLock()
  if (!sealed.ok) {
    logger.warn(
      `[LockScreen] Profile sealing failed (${sealed.reason ?? 'unknown reason'}); locking anyway with the plaintext profile kept usable`
    )
  }
  // Sealed with the live key: now drop the key so the vault factors presented by the lock screen
  // are verified rather than being a no-op on an already unlocked vault.
  const vaultLocked = await lockVaultForScreen()
  if (!vaultLocked) {
    logger.warn('[LockScreen] Not locking: the vault could not be locked for the gate')
    return false
  }
  return enterLocked(reason)
}

/**
 * Releases the lock screen after the renderer unlocked the vault with a vault factor (merged gate).
 *
 * The lock screen **is** the vault unlock: locking sealed the profile and dropped the master key,
 * so the passphrase / fingerprint / recovery code the panel asked for were genuinely authenticated
 * by `data-platform:vault-unlock`. The renderer calls this right after that succeeds, and the main
 * process stays the authority for the screen: it only clears `locked` when the vault is unlocked
 * now. A locked vault means no factor has been verified yet, so a renderer bug cannot reveal the
 * app.
 */
export function unlockScreenAfterVaultUnlock(): LockUnlockResult {
  if (!locked) return { ok: true }
  if (readVaultState() !== 'unlocked') return { ok: false, reason: 'unavailable' }

  locked = false
  applyContentProtection(false)
  logger.info('[LockScreen] Unlocked through the vault')
  broadcast()
  return { ok: true }
}

/** Settings-page switch / auto-lock duration (both can be changed through dedicated channels besides the general settings channel) */
export function configureLock(patch: {
  enabled?: boolean
  autoLockMinutes?: number
}): LockScreenSnapshot {
  const next: Partial<Lock> = {}
  if (typeof patch.enabled === 'boolean') {
    // The vault is the unlock factor: enabling the screen without a vault would lock the user out.
    next.view = patch.enabled && readVaultState() !== 'uninitialized'
    if (patch.enabled && !next.view) {
      logger.info('[LockScreen] Cannot enable the lock screen before a vault exists')
    }
  }
  if (patch.autoLockMinutes !== undefined && isAutoLockMinutes(patch.autoLockMinutes)) {
    next.autoLockMinutes = patch.autoLockMinutes
  }
  if (Object.keys(next).length > 0) writeStoredLock(next)

  if (next.view === false && locked) {
    locked = false
    applyContentProtection(false)
    logger.info('[LockScreen] Unlocked by disabling lock screen')
  }
  broadcast()
  return getLockScreenSnapshot()
}

function checkIdleLock(): void {
  const lock = readStoredLock()
  if (locked || !lock.view || lock.autoLockMinutes <= 0) return
  // Idle auto-lock must never interrupt a running AI turn (a user turn, a scheduled task or a goal
  // follow-up): wait for the next idle tick. The turn finishes with the database still open, and
  // the screen locks once the app is actually idle. Explicit locks (Esc / minimize / system lock)
  // still stop the turn cleanly before sealing — see quiesceHarnessTurns().
  if (hasActiveHarnessTurn()) return
  try {
    const idleSeconds = powerMonitor.getSystemIdleTime()
    if (idleSeconds >= lock.autoLockMinutes * 60) void lockNow('idle')
  } catch (error) {
    // Some platforms / headless sessions cannot read idle time: auto-lock degrades to off, manual locking is unaffected
    logger.debug('[LockScreen] getSystemIdleTime unavailable:', error)
  }
}

/**
 * Locks at startup (called once per app launch, before the window is created).
 *
 * Why required: `locked` is only main-process memory and resets when the process exits — with the
 * old behavior "locked → quit from the tray / close the app → reopen" exposed everything, so a
 * single action bypassed the lock and it might as well not exist. As long as the user has enabled
 * the lock screen and the vault exists, the first frame of every launch is behind the lock screen.
 *
 * Called before the window is created: the snapshot re-sent by the main window's `attachLockScreen`
 * on the first `did-finish-load` is already `locked=true`, so the UI never flashes the content
 * before the overlay covers it.
 */
export function lockOnStartup(): boolean {
  // Synchronous on purpose: the first frame of every launch must already be behind the lock screen.
  // No sealing happens here — the database has not been opened yet, and a profile that was sealed by
  // the previous run is handled by the startup vault gate (the splash page asks for the vault
  // unlock before the database is opened).
  return enterLocked('startup')
}

/** Starts the auto-lock watcher (idempotent; registerLockIpc calls it once after the app is ready) */
export function startLockScreenWatcher(): void {
  if (watcherStarted) return
  watcherStarted = true

  // Lock on every launch: otherwise "quit the app and reopen it" is a shortcut around the lock screen
  lockOnStartup()

  idleTimer = setInterval(checkIdleLock, IDLE_TICK_MS)
  // Do not keep the process alive
  idleTimer.unref?.()

  // System lock / suspend: clear signals that the user left, lock immediately
  try {
    powerMonitor.on('lock-screen', () => {
      void lockNow('system-lock')
    })
    powerMonitor.on('suspend', () => {
      void lockNow('suspend')
    })
  } catch (error) {
    logger.debug('[LockScreen] powerMonitor system events unavailable:', error)
  }
}

/** Blocks reload / devtools shortcuts while locked (the content is already in the DOM, so the UI cannot be the only defense) */
function isBlockedShortcut(input: Electron.Input): boolean {
  if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return false
  const key = (input.key || '').toLowerCase()
  const ctrl = input.control || input.meta
  if (key === 'f5' || key === 'f12') return true
  if (ctrl && (key === 'r' || key === 'j')) return true
  if (ctrl && input.shift && (key === 'i' || key === 'c' || key === 'r')) return true
  if (ctrl && input.alt && (key === 'i' || key === 'j')) return true
  return false
}

/**
 * Wires the main window into the lock-screen state machine (rewired when the window is recreated):
 * - re-send the current state whenever a page finishes loading — a reload / crash recovery is still
 *   locked;
 * - lock immediately on minimize or hide-to-tray;
 * - block reload and devtools shortcuts while locked.
 */
export function attachLockScreen(win: BrowserWindow): void {
  applyContentProtection(locked)

  win.webContents.on('did-finish-load', () => {
    safeSend(win.webContents, 'lock-screen-changed', getLockScreenSnapshot())
  })

  win.on('minimize', () => {
    void lockNow('minimize')
  })
  win.on('hide', () => {
    void lockNow('hide')
  })

  win.webContents.on('before-input-event', (event, input) => {
    if (!locked) return
    if (isBlockedShortcut(input)) event.preventDefault()
  })

  // In dev, F12 opens DevTools directly through electron-toolkit's shortcut helper (its
  // before-input-event is registered earlier than ours, so we cannot intercept it). While locked,
  // close DevTools as soon as it opens: the text in the DOM is CSS-blurred, but the Elements panel
  // can still read it, so this backdoor must not stay open.
  win.webContents.on('devtools-opened', () => {
    if (!locked) return
    try {
      win.webContents.closeDevTools()
    } catch {
      // Ignore
    }
  })
}
