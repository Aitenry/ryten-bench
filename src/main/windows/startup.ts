import { app, dialog, ipcMain } from 'electron'
import { rename } from 'fs/promises'
import logger from 'electron-log'
import { createDatabase, getDatabaseDir, type Database } from '../database/loading'
import { runMigrations } from '../database/orm'
import { applyWorkspaceSettings } from '../database/workspace-settings'
import { setDatabaseInstance, setInitializationPromise, getDatabaseRef } from '../database/instance'
import { isDatabaseKeyRequiredError } from '../database/readiness'
import {
  withDeferredSealCriticalSection,
  enterDeferredSealCriticalSection
} from '../lock/critical-section'
import {
  releaseStartupDeferredSeal,
  reconcileLockScreenWithoutVault,
  configureLock,
  getPublicLockSettings,
  lockOnStartup,
  isVaultAvailableForLockScreen,
  awaitDeviceKeyRemoval
} from '../lock/service'
import { initKeystore } from '../crypto/provider-key'
import { settingsStore } from '../context'
import { getSettingsRecovery } from '../settings-backup'
import { applySettingsRecoveryLockPolicy, SETTINGS_RECOVERY_LOCK_REASON } from '../settings-file'
import {
  isProfileSealedOnDisk,
  tryAutoUnlockProfileWithDeviceKey
} from '../data-platform/vault/profile-vault-runtime'
import { backupSeam } from '@backup'
import { safeSend } from '../safe-send'
import { mainMessages } from '../i18n'
import { GraphSettings, HarnessSettings, TraySettings } from '../types/settings'
import { DEFAULT_AUTO_LOCK_MINUTES } from '../lock/constants'
import { getIp } from '../address'
import { startWeatherAutoRefresh } from '../weather'
import { listContributions } from '../plugins/contributions'
import { APP_PRELOAD, type AppHook } from '../plugins/app-hooks'
import { STARTUP_CHANNELS } from '../../shared/ipc/channels'
import { preloadHarness } from '../system/harness'
import { migrateLegacyHarnessSettingsKey } from '../storage/layout'
import { getMainWindow, markInitComplete } from './window-manager'

/** Initialization progress snapshot: the later-mounted splash page (main window renderer) fetches the current state once via `init-state` */
export interface InitSnapshot {
  complete: boolean
  error: string | null
  /**
   * True while the app is waiting for the user to unlock the vault on the splash page before the
   * database may be opened (the previous run left only the sealed profile container on disk).
   */
  vaultUnlockRequired: boolean
  currentTask: string
  progress: number
  taskIndex: number
  totalTasks: number
}

const initSnapshot: InitSnapshot = {
  complete: false,
  error: null,
  vaultUnlockRequired: false,
  currentTask: '',
  progress: 0,
  taskIndex: 0,
  totalTasks: 5
}

/** Set while the startup flow is parked at the vault gate (see `resumeStartupAfterVaultUnlock`). */
let vaultUnlockRequiredFlag = false

function sendToMainWindow(channel: string, payload?: unknown): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  safeSend(win.webContents, channel, payload)
}

/** Initialization progress: update the snapshot and push it to the main window renderer (splash page) */
function sendInitProgress(
  currentTask: string,
  progress: number,
  taskIndex: number,
  totalTasks: number
): void {
  initSnapshot.currentTask = currentTask
  initSnapshot.progress = Math.round(progress)
  initSnapshot.taskIndex = taskIndex
  initSnapshot.totalTasks = totalTasks
  sendToMainWindow(STARTUP_CHANNELS.progress, {
    currentTask,
    progress: Math.round(progress),
    taskIndex,
    totalTasks
  })
}

export function getInitSnapshot(): InitSnapshot {
  return { ...initSnapshot }
}

/** Splash page pulls the current progress (covers initialization advancing before the renderer subscribes) */
export function registerStartupIpc(): void {
  ipcMain.handle(STARTUP_CHANNELS.state, () => getInitSnapshot())
}

/**
 * Older versions stored the AI assistant settings under the `chat` key; after the module
 * rename everything uses `harness`.
 *
 * The migration lives in `storage/layout.ts` (the earlier-starting `bootstrapStorageLayout()`
 * already calls it once; calling it again here is an idempotent safety net so the old config
 * is readable even when the initialization flow runs on its own).
 */
async function loadConfig(): Promise<void> {
  migrateLegacyHarnessSettingsKey()
  const ipConfig = settingsStore.get('ip')
  const lockPermission = settingsStore.get('lock')
  const graphConfig = settingsStore.get('graph')
  const harnessConfig = settingsStore.get('harness')
  const configPromises: Promise<void>[] = []

  if (!ipConfig) {
    // IP data is a non-critical dependency: fetch it silently in the background without
    // blocking initialization
    getIp()
      .then((ip) => {
        if (ip) {
          settingsStore.set('ip', ip)
          // Re-create the weather auto-refresh timer once the IP is ready (the main window was
          // created before the IP was available, so startWeatherAutoRefresh returned early and
          // the timer would never start in this session)
          startWeatherAutoRefresh()
        }
      })
      .catch(() => {})
  }
  if (!lockPermission) {
    configPromises.push(
      Promise.resolve().then(() => {
        // The screen is unlocked with the vault factors, so no passcode digest is seeded here any
        // more; the toggle starts off until the user enables it from System data -> Vault.
        settingsStore.set('lock', {
          view: false,
          autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES
        })
      })
    )
  } else if (
    lockPermission &&
    typeof lockPermission === 'object' &&
    !Array.isArray(lockPermission) &&
    'code' in lockPermission
  ) {
    // Migration: older versions stored a 6-digit passcode digest in the lock section. The vault is
    // the only unlock now, so remove the residual field from the settings file.
    const migratedLock = { ...(lockPermission as Record<string, unknown>) }
    delete migratedLock.code
    settingsStore.set('lock', migratedLock)
  }
  if (!graphConfig) {
    configPromises.push(
      Promise.resolve().then(() => {
        settingsStore.set('graph', {
          maxConcurrency: 8,
          enableGleaning: true,
          gleaningThreshold: 50,
          maxChunkSize: 2000
        } as GraphSettings)
      })
    )
  }
  if (!harnessConfig) {
    configPromises.push(
      Promise.resolve().then(() => {
        settingsStore.set('harness', {} as HarnessSettings)
      })
    )
  }
  if (!settingsStore.get('tray')) {
    configPromises.push(
      Promise.resolve().then(() => {
        settingsStore.set('tray', { closeToTray: true } as TraySettings)
      })
    )
  }

  try {
    await Promise.all(configPromises)
  } catch (error) {
    logger.error('Error loading config:', error)
  }
}

/**
 * Consumes the settings-recovery outcome at startup (SHELL-04; follow-ups R6-N2/N3).
 *
 * The documented contract ("deleting the settings file must not be a way around the lock screen")
 * was only a comment: `settingsStartupRecovery` / `getSettingsRecovery()` were computed at module
 * load but never read, so a profile whose `settings.json` **and** `settings.backup.json` were
 * corrupt started with defaults (lock screen off) and no forced lock.
 *
 * When recovery could not restore a trustworthy lock setting, startup re-enables the lock switch
 * through the lock service and puts the screen up. The forced lock is **persisted** (chosen
 * semantics): the recovered preference is not trustworthy, so the safe value is written and stays
 * until the user turns the switch off again; a launch-scoped override would leave the settings UI
 * disagreeing with the actual state and would have to keep the keystore copy, which the silent
 * device-key auto-unlock could then use behind the forced screen.
 *
 * Two gates must agree for the switch to take effect (R6-N2): the decision and the lock service use
 * the same `isVaultAvailableForLockScreen()` predicate, so an inconsistent-vault profile (metadata
 * on disk while the vault service instance reports uninitialized) cannot silently skip the lock.
 *
 * Ordering (R6-N3): the policy resolves only after the keystore-copy removal that enabling the
 * lock started has settled. The device-key auto-unlock below therefore cannot race a pending
 * removal: the copy is either gone (the startup falls back to the vault gate) or the removal failed
 * and was logged, while the screen stays up either way. The screen phase reuses `lockOnStartup`
 * (same reason-scoped entry as a normal launch), which arms the startup seal gate so the at-rest
 * transition keeps waiting for initialization/preload instead of dropping the vault key mid-startup.
 *
 * A profile without a vault is left alone: forcing a lock screen it cannot clear would strand the
 * user, and `reconcileLockScreenWithoutVault()` has already repaired that inconsistent state.
 */
async function enforceSettingsRecoveryLockPolicy(): Promise<void> {
  const lock = getPublicLockSettings()
  const outcome = await applySettingsRecoveryLockPolicy({
    recovery: getSettingsRecovery(),
    lockEnabled: lock.view,
    vaultAvailable: isVaultAvailableForLockScreen(),
    ports: {
      enableLock: () => configureLock({ enabled: true }),
      putScreenUp: () => {
        lockOnStartup(SETTINGS_RECOVERY_LOCK_REASON)
      },
      awaitDeviceKeyRemoval
    }
  })
  if (outcome === 'forced') {
    logger.warn(
      '[Init] Settings recovery could not confirm the lock-screen state; the lock screen was enabled (persisted) and is up for this launch'
    )
  } else if (outcome === 'unavailable') {
    logger.warn(
      '[Init] Settings recovery could not confirm the lock-screen state, but no unlock factor is available; starting without a forced lock'
    )
  }
}

/**
 * Detecting a database startup failure: when PGlite cannot start, drizzle only throws
 * "Failed query: CREATE SCHEMA …" while the real cause hides in the cause chain (e.g.
 * RuntimeError: Aborted(); the Postgres-side "could not locate a valid checkpoint record"
 * is only written to stdout). Print the whole cause chain here, otherwise the log is left
 * with a single SQL line that gives no clue where to start.
 */
function describeErrorChain(err: unknown): string {
  const parts: string[] = []
  let current: unknown = err
  for (let depth = 0; current instanceof Error && depth < 5; depth += 1) {
    parts.push(`${current.name}: ${current.message}`)
    current = (current as { cause?: unknown }).cause
  }
  return parts.length > 0 ? parts.join(' ← ') : String(err)
}

/** Typical signs that the database cannot start (local cluster corruption / crash recovery needed but impossible) */
function looksLikeDatabaseStartupFailure(err: unknown): boolean {
  const text = describeErrorChain(err)
  return (
    /Failed query/i.test(text) ||
    /Aborted\(\)/i.test(text) ||
    /PGlite failed to initialize/i.test(text) ||
    /could not locate a valid checkpoint record/i.test(text) ||
    /incorrect checksum in control file/i.test(text)
  )
}

/**
 * Fallback for a corrupt database: rename the corrupt directory to keep it on record (do not
 * delete it) so the app can stay usable with an empty database.
 *
 * Why this is needed: PGlite is an embedded Postgres with **no repair tools such as
 * pg_resetwal**. Once the checkpoint record in pg_control/WAL is corrupted (abnormal exit, or
 * two processes opening the same directory at once), the cluster can never start again, and
 * until then the app simply stayed stuck on the "initialization failed" splash page (the main
 * window never shows), leaving the user with neither the reason nor a way to recover.
 *
 * Archive rather than delete: the data pages in the corrupt directory are usually intact, so
 * `node scripts/recover-pglite.mjs` can rescue sessions/documents and other data (that script
 * is the recovery flow actually used in the 2026-09-18 incident).
 */
async function offerDatabaseReset(
  err: unknown
): Promise<'recovered' | 'declined' | 'not-applicable'> {
  const text = describeErrorChain(err)
  if (!looksLikeDatabaseStartupFailure(err)) return 'not-applicable'

  const m = mainMessages().dialog
  logger.error(`[Init] Database failed to start, data directory may be corrupted: ${text}`)
  const { response } = await dialog.showMessageBox({
    type: 'error',
    noLink: true,
    title: m.dbStartupFailedTitle,
    message: m.dbStartupFailedMessage,
    detail: m.dbStartupFailedDetail,
    buttons: [m.dbStartupFailedReset, m.dbStartupFailedQuit],
    defaultId: 0,
    cancelId: 1
  })
  if (response !== 0) return 'declined'

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDir = `${getDatabaseDir()}.corrupt-${stamp}`
  try {
    await rename(getDatabaseDir(), backupDir)
    logger.warn(`[Init] Corrupt database directory archived: ${backupDir}`)
  } catch (renameErr) {
    logger.error(
      '[Init] Failed to archive corrupt directory (may be in use by another process):',
      renameErr
    )
    return 'declined'
  }
  return 'recovered'
}

/**
 * Run the "splash preload": preload of system features (AI assistant) plus hooks contributed
 * by third-party plugins (`app.preload`).
 *
 * Each one is wrapped in try/catch: a preload failure is only logged — preload is an optional
 * accelerator and must not hold an otherwise working startup flow on the splash page.
 */
async function runPreloadHooks(): Promise<void> {
  try {
    await preloadHarness()
  } catch (err) {
    logger.warn('[Init] AI assistant preload failed:', err)
  }
  for (const hook of listContributions<AppHook>(APP_PRELOAD)) {
    try {
      await hook.run()
    } catch (err) {
      logger.warn(`[Init] Preload hook failed (${hook.label}):`, err)
    }
  }
}

/**
 * Startup steps **before** the database is opened (config values + keystore).
 *
 * The database steps are separate because a sealed profile must not be opened — not even with an
 * empty database — until the vault has been unlocked and the container extracted (see
 * `isProfileSealedOnDisk`). Splitting them keeps the splash page's progress bar and the failure
 * recovery identical for both paths.
 */
const PRE_STEPS = 2
const DATABASE_STEPS = 3
const TOTAL_STEPS = PRE_STEPS + DATABASE_STEPS

let startupDatabase: Database | null = null

/** Resolves/rejects the startup chain once the vault gate has been satisfied. */
let vaultGate: {
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
} | null = null
/** True while the post-unlock database initialization runs (guards a duplicate resume). */
let resumingAfterVaultUnlock = false

function createVaultGate(): void {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((done, fail) => {
    resolve = done
    reject = fail
  })
  // The initialization chain awaits this promise; attach a no-op catch so a rejection that arrives
  // before the await is not reported as an unhandled rejection.
  promise.catch(() => undefined)
  vaultGate = { promise, resolve, reject }
}

/**
 * Puts the startup flow back at the vault-unlock gate (splash unlock).
 *
 * Used both for a profile that is sealed on disk and for the recoverable case where opening the
 * database failed because its directory is encrypted at rest and no vault key is installed (for
 * example a stale legacy `vault-profile.bin` next to an already-encrypted database directory). The
 * existing gate promise is reused: callers already awaiting it stay parked until a later unlock
 * succeeds, and `resumeStartupAfterVaultUnlock()` can run again.
 */
function armVaultGate(): void {
  if (!vaultGate) createVaultGate()
  vaultUnlockRequiredFlag = true
  initSnapshot.vaultUnlockRequired = true
  initSnapshot.error = null
  const m = mainMessages()
  sendInitProgress(
    m.splash.stepUnlockVault,
    (PRE_STEPS / TOTAL_STEPS) * 100,
    PRE_STEPS + 1,
    TOTAL_STEPS
  )
  sendToMainWindow(STARTUP_CHANNELS.vaultUnlockRequired)
}

/** Sleep helper for bounded cleanup waits (timer does not hold the process). */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * Clears the partially opened database after a recoverable "vault key missing" open failure so the
 * next unlock starts from a clean state. Never throws.
 */
async function discardPartialStartupDatabase(): Promise<void> {
  const partial = startupDatabase
  startupDatabase = null
  if (!partial) return
  try {
    await Promise.race([partial.close(), sleep(2000)])
  } catch (error) {
    logger.warn('[Init] Failed to close the partially opened database:', error)
  }
  if (getDatabaseRef() === partial) setDatabaseInstance(null)
}

/** Runs the connect/migrations/workspace steps (also the resume path after a vault unlock). */
async function runDatabaseInitializationSteps(): Promise<void> {
  // Critical section: the lock screen's deferred at-rest transition must not drop the vault key
  // while the startup steps (including a legacy -> encrypted migration) are running.
  await withDeferredSealCriticalSection('startup-database-initialization', async () => {
    const m = mainMessages()
    const steps: { name: string; execute: () => Promise<void> }[] = [
      {
        name: m.splash.stepConnectDatabase,
        execute: async () => {
          // The vault-unlock path already reopened the database through the profile controller
          // (`profile-vault-runtime` Handle.reopen); opening a second PGlite instance on the same
          // directory would corrupt it. Reuse the existing connection when one is present.
          const existing = getDatabaseRef()
          if (existing?.isInitialized()) {
            startupDatabase = existing
            return
          }
          startupDatabase = await createDatabase()
        }
      },
      {
        name: m.splash.stepRunMigrations,
        execute: async () => {
          await runMigrations(startupDatabase!.getDatabase())
        }
      },
      {
        name: m.splash.stepInitWorkspace,
        execute: async () => {
          await applyWorkspaceSettings(startupDatabase!.getDatabase())
          // Encrypted storage: migrations and the workspace reconciliation so far live only in the
          // in-memory database. Take one snapshot before the splash page reports ready, otherwise a
          // crash right after startup would lose the migration writes. No-op for the legacy layout.
          await startupDatabase!.flushSnapshot()
        }
      }
    ]
    for (let i = 0; i < steps.length; i += 1) {
      const index = PRE_STEPS + i
      sendInitProgress(steps[i].name, (index / TOTAL_STEPS) * 100, index + 1, TOTAL_STEPS)
      await steps[i].execute()
    }
    // Expose database access only after table creation and workspace migration have finished:
    // during warm-up the renderer may already issue queries, and exposing it early causes
    // "relation ... does not exist".
    setDatabaseInstance(startupDatabase)
    sendInitProgress(m.splash.stepCompleted, 100, TOTAL_STEPS, TOTAL_STEPS)
  })
}

/**
 * Database initialization with the existing corrupt-cluster recovery flow.
 *
 * Kept separate from `performInitializationTasks` because it also runs on the resume path after the
 * startup vault gate is satisfied.
 *
 * The missing-key case is **recoverable**, not fatal: the database directory is encrypted at rest
 * and the vault key was not installed yet (startup raced a lock or the profile gate was missed).
 * Re-arm the vault gate so the next unlock can resume; only any other error surfaces normally.
 */
type DatabaseInitializationOutcome = 'ready' | 'vault-required'

async function initializeDatabase(): Promise<DatabaseInitializationOutcome> {
  try {
    await runDatabaseInitializationSteps()
    return 'ready'
  } catch (err) {
    if (isDatabaseKeyRequiredError(err)) {
      logger.warn(
        '[Init] The database is encrypted at rest and the vault key is not installed; re-arming the vault unlock gate instead of failing initialization'
      )
      await discardPartialStartupDatabase()
      return 'vault-required'
    }
    // Database failed to start: close the failed instance first (on Windows an unreleased handle
    // makes renaming the directory fail), then offer the user an actionable way out; other errors
    // are rethrown as-is (the splash page shows a failure notice)
    logger.error(`[Init] Initialization failed (cause chain): ${describeErrorChain(err)}`)
    try {
      // Explicit assertion: the database is only assigned inside the step callbacks
      const failedDb = startupDatabase as Database | null
      await Promise.race([
        failedDb ? failedDb.close() : Promise.resolve(),
        new Promise((resolve) => setTimeout(resolve, 2000))
      ])
    } catch (closeErr) {
      logger.warn('[Init] Error while closing failed database instance:', closeErr)
    }
    const outcome = await offerDatabaseReset(err)
    if (outcome !== 'recovered') {
      // User chose to quit: tell the splash page to show the error, then quit immediately
      if (outcome === 'declined') {
        initSnapshot.error = describeErrorChain(err)
        sendToMainWindow(STARTUP_CHANNELS.error, initSnapshot.error)
        setTimeout(() => app.quit(), 300)
      }
      throw err
    }
    startupDatabase = null
    await runDatabaseInitializationSteps()
    return 'ready'
  }
}

/**
 * Starts the database initialization after the startup vault gate was satisfied.
 *
 * Called by the data-platform unlock handler when the user unlocks the vault from the splash page.
 * Returns false when the startup flow is not waiting for a vault unlock (normal launches and
 * runtime unlocks from the Vault page).
 */
export function resumeStartupAfterVaultUnlock(): boolean {
  if (!vaultUnlockRequiredFlag || !vaultGate || resumingAfterVaultUnlock) return false
  resumingAfterVaultUnlock = true
  vaultUnlockRequiredFlag = false
  initSnapshot.vaultUnlockRequired = false
  const gate = vaultGate
  // Covers the "pending runDatabaseInitializationSteps resume": from this call until the resumed
  // steps settle, the deferred lock seal must not drop the vault key.
  const releaseResumeSection = enterDeferredSealCriticalSection('startup-vault-resume')
  logger.info('[Init] Vault unlocked; continuing database initialization')
  void initializeDatabase()
    .then((outcome) => {
      if (outcome === 'vault-required') {
        // The key was missing again (for example a concurrent lock dropped it): stay parked at the
        // gate instead of failing the splash page; the next unlock resumes again.
        logger.warn('[Init] The database key is still missing; the vault gate stays armed')
        armVaultGate()
        return
      }
      gate.resolve()
    })
    .catch((error) => {
      logger.error('[Init] Database initialization failed after the vault unlock:', error)
      initSnapshot.error = describeErrorChain(error)
      sendToMainWindow(STARTUP_CHANNELS.error, initSnapshot.error)
      gate.reject(error)
    })
    .finally(() => {
      releaseResumeSection()
      resumingAfterVaultUnlock = false
    })
  return true
}

/** Runs the startup steps up to and including the keystore, then either gates or opens the DB. */
async function performInitializationTasks(): Promise<boolean> {
  const m = mainMessages()
  // Steps before the database is touched: config / keystore. The names are the copy visible on the
  // splash page and follow the UI language (fetched once; the language does not change at startup).
  const preSteps: { name: string; execute: () => Promise<void> | void }[] = [
    {
      name: m.splash.stepLoadConfig,
      execute: async () => {
        await loadConfig()
        // "Lock on startup" is handled in one place by startLockScreenWatcher() (before the window
        // is created), and restoring the settings file from a backup happens even earlier (restore
        // runs during context module evaluation). `enforceSettingsRecoveryLockPolicy()` below is the
        // only extra lock trigger: it covers an unrecoverable settings loss, where the persisted
        // lock switch cannot be trusted any more.
      }
    },
    {
      name: m.splash.stepInitKeystore,
      execute: async () => {
        initKeystore()
      }
    }
  ]

  for (let i = 0; i < preSteps.length; i += 1) {
    sendInitProgress(preSteps[i].name, (i / TOTAL_STEPS) * 100, i + 1, TOTAL_STEPS)
    await preSteps[i].execute()
  }

  // A persisted lock-screen switch without a vault cannot be cleared by any factor; repair it before
  // the data key is restored, otherwise the stale switch keeps the keystore copy disabled forever.
  reconcileLockScreenWithoutVault()

  // Consume the settings-recovery outcome before the data key is restored: an unrecoverable settings
  // loss must force the vault-backed lock screen instead of silently starting with defaults
  // (SHELL-04). This needs the window (created before startup initialization) for the screen phase.
  // Awaiting is required: the helper only resolves after the keystore-copy removal that enabling the
  // lock started has settled, so the device-key auto-unlock below cannot race it (R6-N3).
  await enforceSettingsRecoveryLockPolicy()

  // Zero-setup profiles: restore the data key from the OS keystore before deciding whether the
  // splash must ask for a vault factor. A user who never created a vault (or who left the lock
  // screen disabled) starts straight into the app with a working key, so backups and sync are not
  // gated on an explicit setup step.
  const autoUnlocked = await tryAutoUnlockProfileWithDeviceKey()
  // The previous run sealed the profile (lock screen / quit) and only the container is on disk:
  // creating the PGlite directory now would look like a fresh, empty profile. Wait for a vault
  // unlock from the splash page instead; the data-platform unlock handler calls
  // `resumeStartupAfterVaultUnlock()`.
  if (!autoUnlocked && isProfileSealedOnDisk()) {
    armVaultGate()
    logger.info(
      '[Init] The local profile is sealed; waiting for a vault unlock before opening the database'
    )
    return false
  }

  const outcome = await initializeDatabase()
  if (outcome === 'vault-required') {
    // Recoverable: the directory is encrypted at rest but no key is installed. Park at the gate and
    // let the next unlock resume instead of marking initialization permanently failed.
    armVaultGate()
    return false
  }
  if (autoUnlocked) {
    // The normal unlock handler starts the maintenance loop; the device-key path has no such
    // handler, so start it here now that the database is ready. The job re-checks readiness and
    // simply pauses when something is still missing.
    void backupSeam.startMaintenance()
  }
  return true
}

/**
 * Run startup initialization (database / config / keystore / workspace migration / plugin
 * preload).
 *
 * Per the user's 2026-11-20 decision: **no separate loading window is created anymore** — the
 * main window is created first and shown immediately, the splash page lives in the main window
 * renderer (StartupSplash), and the main UI appears once all data has loaded. So this only runs
 * the initialization tasks; progress is exposed to the renderer through the `init-progress`
 * event plus the `init-state` snapshot.
 */
export function runStartupInitialization(): Promise<void> {
  const initPromise = performStartupInitialization()
  setInitializationPromise(initPromise)
  return initPromise
}

async function performStartupInitialization(): Promise<void> {
  try {
    // Critical section around the whole startup pass (config/keystore + database open/migrations):
    // a lock triggered while the window is already visible must not seal/drop the vault key in the
    // middle of it. The section ends before the splash waits at the vault gate.
    const databaseReady = await withDeferredSealCriticalSection(
      'startup-initialization',
      performInitializationTasks
    )
    if (!databaseReady) {
      // Startup is parked at the vault gate: the lock screen may now perform its at-rest phase
      // (the database is not open and no key has been installed yet).
      releaseStartupDeferredSeal('startup (parked at the vault gate)')
      // A sealed profile pauses the flow until the user unlocks the vault on the splash page.
      if (vaultGate) await vaultGate.promise
    }
    logger.info('All initialization tasks completed.')
    // Preload data (done during the splash phase): the AI assistant preload is called
    // directly, while third-party plugin preload is provided by the `app.preload` hooks they
    // contribute — disabling a plugin stops its preload.
    await runPreloadHooks()
    if (databaseReady) {
      // Initialization finished: only now may the startup lock schedule its deferred seal.
      releaseStartupDeferredSeal('startup')
    }
    initSnapshot.complete = true
    initSnapshot.progress = 100
    initSnapshot.error = null
    sendToMainWindow(STARTUP_CHANNELS.complete)
    markInitComplete()
  } catch (err) {
    logger.error('Initialization failed:', err)
    initSnapshot.error = describeErrorChain(err)
    sendToMainWindow('init-error', initSnapshot.error)
  }
}
