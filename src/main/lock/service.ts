import { app, BrowserWindow, powerMonitor } from 'electron'
import logger from 'electron-log'
import { activeHarnessStreams, settingsStore } from '../context'
import { getDatabaseRef } from '../database/instance'
import { stopProfileBackupMaintenance } from '../data-platform/app/backup-maintenance-job'
import { sealProfileForLock } from '../data-platform/vault/profile-vault-runtime'
import { getVaultService } from '../data-platform/vault/runtime'
import { scheduleRunner } from '../runtime/harness/schedule-runner'
import { safeSend } from '../safe-send'
import { getMainWindow } from '../windows/window-manager'
import type { Lock, LockScreenSnapshot, LockUnlockResult } from '../types/settings'
import { DEFAULT_AUTO_LOCK_MINUTES, isAutoLockMinutes } from './constants'
import { DeferredSealCoordinator, hasRegisteredActiveWork } from './deferred-seal'

/**
 * Lock-screen state machine (the main process is the **single source of truth**).
 *
 * The lock screen is implemented by the vault: the renderer presents the shared unlock panel
 * (fingerprint / passphrase / recovery code — see `components/system/UnlockPanel.tsx`), and the
 * legacy 6-digit app passcode has been removed. A profile without a vault has no factor to offer,
 * so the screen refuses to lock rather than showing a screen nobody can get past.
 *
 * Locking is a **two-phase** transition (user requirement, 2026-12): locking must not interrupt an
 * in-progress AI turn, scheduled run or background job.
 *
 * 1. **Screen phase, immediate:** the lock state flips, content protection is enabled and the
 *    renderer shows the lock screen. The profile stays plaintext, the database stays open and the
 *    vault master key stays in memory, so all in-flight work continues normally (no aborted turns,
 *    no `Database has not been initialized yet` bursts).
 * 2. **At-rest phase, deferred:** once `activeHarnessStreams`, the schedule runner and every
 *    registered background probe have drained, the profile is sealed (which closes the database),
 *    the backup-maintenance loop is stopped and the vault master key is dropped. From that point the
 *    lock screen is a real vault gate: unlocking verifies a vault factor.
 *
 * Unlocking before the deferred transition runs simply cancels it (nothing was sealed and no key was
 * dropped for this lock). Quitting the app is unaffected: the lifecycle path still aborts streams
 * and seals the profile on exit.
 *
 * The old fatal problems remain solved:
 *  - `locked` lives in the main process (reload / window recreation never reveals content);
 *  - verification runs in the main process (the vault service authenticates the factor);
 *  - idle auto-lock (`powerMonitor.getSystemIdleTime`), minimize/hide, and system lock/suspend lock
 *    immediately;
 *  - while locked, window-level content protection is on: screenshots/recordings/shares show a
 *    black rectangle.
 */

/** Idle check interval (second-level precision is enough; a tighter loop only wastes power) */
const IDLE_TICK_MS = 15_000
/** Upper bound for the lock-time encrypted snapshot; the screen is already up, work keeps running. */
const LOCK_SNAPSHOT_TIMEOUT_MS = 10_000

let locked = false
let idleTimer: ReturnType<typeof setInterval> | null = null
let watcherStarted = false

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
 * A profile without a vault cannot be unlocked, so it never locks; a failed read is treated as
 * "uninitialized" for the same reason.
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
 * True while the open database is encrypted at rest (vault-backed snapshot layout).
 *
 * In this layout locking must not close the database: the on-disk bytes are already ciphertext, the
 * in-memory database key stays installed, and in-flight AI turns / scheduled runs keep working.
 */
function hasEncryptedDatabase(): boolean {
  const database = getDatabaseRef()
  return database !== null && database.isInitialized() && database.isEncrypted
}

/**
 * True while AI turns, scheduled runs, the sync loop or another registered background job still
 * uses the open profile. The deferred seal waits for this to turn false.
 */
function hasDrainingProfileWork(): boolean {
  // Encrypted-at-rest storage: there is nothing to seal or close, so there is nothing to drain.
  // Locking flushes a bounded snapshot and drops the vault master key while all work keeps running.
  if (hasEncryptedDatabase()) return false
  if (activeHarnessStreams.size > 0) return true
  try {
    if (scheduleRunner.isBusy()) return true
  } catch {
    // The schedule store is not configured in this build: nothing can be running.
  }
  return hasRegisteredActiveWork()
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
 * Flushes a bounded encrypted snapshot for the lock transition.
 *
 * Runs in the background (the screen is already up) and never rejects: a failed or slow snapshot
 * leaves the previous complete snapshot on disk, which is a safe state. The database stays open.
 */
async function flushEncryptedSnapshotForLock(): Promise<void> {
  const database = getDatabaseRef()
  if (!database || !database.isEncrypted) return
  try {
    const flushed = await database.flushSnapshot({ timeoutMs: LOCK_SNAPSHOT_TIMEOUT_MS })
    if (flushed) {
      logger.info('[LockScreen] Encrypted database snapshot flushed for the lock screen')
    } else {
      logger.warn(
        '[LockScreen] Encrypted database snapshot still running after the lock screen went up; it continues in the background'
      )
    }
  } catch (error) {
    logger.warn('[LockScreen] Failed to flush the encrypted database snapshot:', error)
  }
}

/**
 * The at-rest phase of a lock.
 *
 * Two layouts:
 * - **encrypted at rest** (vault-backed snapshot store): the database is already ciphertext on disk
 *   and must stay open, so only a bounded snapshot is flushed and the vault master key dropped —
 *   in-flight AI turns and scheduled runs keep using the open database;
 * - **legacy nodefs**: seal the profile (closes the database), stop the maintenance loop and drop
 *   the vault key. Runs only after the deferred drain has finished.
 */
async function sealProfileForDeferredLock(): Promise<void> {
  if (hasEncryptedDatabase()) {
    // Order matters: make the committed writes durable first, then seal (a no-op for encrypted
    // storage) and finally drop the master key the sync/backup cipher needs.
    await flushEncryptedSnapshotForLock()
    const skipped = await sealProfileForLock()
    logger.info(
      `[LockScreen] Encrypted database stays open for the lock screen (profile seal ${skipped.action}: ${skipped.reason ?? 'done'})`
    )
    await lockVaultForScreen()
    return
  }
  const sealed = await sealProfileForLock()
  if (!sealed.ok) {
    logger.warn(
      `[LockScreen] Profile sealing failed (${sealed.reason ?? 'unknown reason'}); the lock screen stays up with the plaintext profile kept usable`
    )
  }
  await lockVaultForScreen()
}

/** Single-flight deferred at-rest transition for the current lock session. */
const deferredSeal = new DeferredSealCoordinator({
  hasActiveWork: hasDrainingProfileWork,
  seal: sealProfileForDeferredLock,
  logger: {
    info: (message) => logger.info(message),
    warn: (message, error) => logger.warn(message, error)
  }
})

/** Kicks off (idempotently) the deferred at-rest transition after the lock screen is already up. */
function startDeferredSeal(reason: string): void {
  void deferredSeal.schedule().then((outcome) => {
    if (outcome === 'sealed') {
      logger.info(
        hasEncryptedDatabase()
          ? `[LockScreen] At-rest transition completed after the ${reason} lock; the database stayed open on encrypted storage and the vault key is dropped`
          : `[LockScreen] Deferred seal completed after the ${reason} lock; the local profile is sealed and the vault key is dropped`
      )
    }
  })
}

/**
 * Puts the lock screen up immediately (screen phase of the lock).
 *
 * In the legacy layout the profile stays plaintext, the database stays open and the vault key stays
 * in memory until the deferred drain finishes. With encrypted-at-rest storage the database stays
 * open permanently: in-flight AI turns, scheduled runs and background jobs continue unaffected
 * while a bounded snapshot is flushed and the vault master key is dropped.
 */
function enterLocked(reason: string): boolean {
  const lock = readStoredLock()
  if (locked) return false
  if (!lock.view) return false
  // A profile without a vault has no unlock factor, so the screen would be a dead end.
  if (readVaultState() === 'uninitialized') {
    logger.debug('[LockScreen] Not locking: no vault exists to unlock the screen with')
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
  logger.info(
    hasEncryptedDatabase()
      ? `[LockScreen] Locked (${reason}); the encrypted database stays open while the vault key is dropped`
      : `[LockScreen] Locked (${reason}); the profile seal waits for active work to drain`
  )
  broadcast()
  return true
}

/** Clears the locked state (screen phase) and restores content protection. */
function clearLocked(reason: string): void {
  locked = false
  applyContentProtection(false)
  logger.info(`[LockScreen] Unlocked (${reason})`)
  broadcast()
}

/** In-flight lock operation; concurrent lock triggers (idle + minimize + system) share one lock. */
let pendingLock: Promise<boolean> | null = null

/**
 * Locks the app. Resolves as soon as the lock screen is up (screen phase); the at-rest transition
 * (bounded snapshot + key drop, or seal + key drop for the legacy layout) runs in the background, so
 * locking never interrupts an AI turn or a scheduled run.
 */
export function lockNow(reason: string): Promise<boolean> {
  if (pendingLock) return pendingLock
  pendingLock = performLock(reason).finally(() => {
    pendingLock = null
  })
  return pendingLock
}

function performLock(reason: string): Promise<boolean> {
  if (!enterLocked(reason)) return Promise.resolve(false)
  startDeferredSeal(reason)
  return Promise.resolve(true)
}

/**
 * Releases the lock screen after the renderer unlocked the vault with a vault factor.
 *
 * Three cases:
 *  - the deferred seal has not started yet (active work is still draining): the unlock cancels it —
 *    nothing was sealed and no vault key was dropped for this lock session;
 *  - the seal is running right now: the unlock is refused (the renderer retries after it finishes,
 *    when the factors can be verified);
 *  - the seal already ran: the lock screen is a real vault gate, so the vault must be unlocked now
 *    (which the data-platform unlock just achieved by verifying the factor).
 */
export function unlockScreenAfterVaultUnlock(): LockUnlockResult {
  if (!locked) return { ok: true }

  if (deferredSeal.cancel()) {
    clearLocked('the deferred profile seal was cancelled by the user')
    return { ok: true }
  }
  if (deferredSeal.isSealing()) {
    logger.info('[LockScreen] Unlock requested while the deferred seal is running; retry after it')
    return { ok: false, reason: 'busy' }
  }
  if (deferredSeal.getState() === 'sealed' && readVaultState() !== 'unlocked') {
    return { ok: false, reason: 'unavailable' }
  }

  // A failed deferred seal leaves the plaintext profile open; unlocking is still allowed (the lock
  // was privacy-only for this session) and the failure is surfaced in the Vault settings page.
  clearLocked('the vault unlock completed')
  return { ok: true }
}

/**
 * App quit performs its own final seal (`sealProfileForQuit` in `lifecycle.ts`); forget any pending
 * deferred seal so it cannot race the quit path. A seal that is already running is left to finish.
 */
export function cancelDeferredSealForQuit(): void {
  deferredSeal.dispose()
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
    if (!next.view && locked && deferredSeal.isSealing()) {
      // The at-rest transition is already closing the database; disabling the screen now would
      // reveal the app with a sealed profile. Keep it enabled and let the seal finish.
      logger.warn('[LockScreen] Cannot disable the lock screen while the deferred seal is running')
      delete next.view
    }
  }
  if (patch.autoLockMinutes !== undefined && isAutoLockMinutes(patch.autoLockMinutes)) {
    next.autoLockMinutes = patch.autoLockMinutes
  }
  if (Object.keys(next).length > 0) writeStoredLock(next)

  if (next.view === false && locked) {
    deferredSeal.cancel()
    clearLocked('the lock screen was disabled')
  }
  broadcast()
  return getLockScreenSnapshot()
}

function checkIdleLock(): void {
  const lock = readStoredLock()
  if (locked || !lock.view || lock.autoLockMinutes <= 0) return
  try {
    const idleSeconds = powerMonitor.getSystemIdleTime()
    // Idle locking uses the same deferred seal: the screen covers the window immediately and the
    // profile is sealed after running AI/scheduled work drains, so an idle timeout never interrupts
    // a background turn.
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
 * before the overlay covers it. The deferred seal is scheduled as usual; at startup it is a no-op
 * for an already-sealed profile (and the database is not open yet).
 */
export function lockOnStartup(): boolean {
  // Synchronous on purpose: the first frame of every launch must already be behind the lock screen.
  const entered = enterLocked('startup')
  if (entered) startDeferredSeal('startup')
  return entered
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
