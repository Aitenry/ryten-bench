/**
 * App-level host of the backup maintenance job.
 *
 * `BackupMaintenance` itself is Electron-free and takes its clock, logger and state subscriber as
 * injected ports. This module is the composition seam for the running app:
 *
 * - it supplies the real `setInterval`/`clearInterval`/`Date.now` clock (timers are unref'd so a
 *   pending maintenance tick never keeps the process alive);
 * - it adapts `electron-log` to the maintenance {@link Logger} port;
 * - it owns one maintenance instance per profile, so the composition root can start it when the
 *   vault is unlocked, stop it on lock/profile switch, and expose `getBackupMaintenanceState()` /
 *   `onBackupMaintenanceState()` to the Data Platform page's status section.
 *
 * Wiring is deliberately left to the composition root: this module does not import Electron IPC
 * itself. `src/main/ipc/data-platform.ts` registers the backup-store provider and the profile
 * readiness predicate once and calls `startProfileBackupMaintenance()` after a successful vault
 * unlock; the vault lock handler and the app lifecycle (`lifecycle.ts`, `profiles/live.ts`) call
 * `stopProfileBackupMaintenance()` / `restartProfileBackupMaintenance()`. `runBackupMaintenanceNow()`
 * backs a "run maintenance now" action. All entry points are idempotent, so overlapping lifecycle
 * events cannot start two loops.
 *
 * A locked or uninitialized vault (or a profile that is still opening after an account switch) is a
 * **paused** state, not a failure: the job refuses to start until the same "database ready + vault
 * unlocked" predicate reports ready, and reports {@link BackupMaintenancePausedReason} instead of
 * running a cycle whose first store read would throw `vault-locked`.
 */
import logger from 'electron-log'
import { IS_PRISTINE_BUILD } from '../../../shared/edition/runtime.ts'
import {
  BackupMaintenance,
  type BackupMaintenanceState,
  type BackupStore,
  type Clock,
  type Logger
} from '../backup/index.ts'

/** Log tag shared by every backup-maintenance line, matching the `[module]` convention. */
export const BACKUP_MAINTENANCE_LOG_TAG = '[DataPlatformBackupMaintenance]'

/** Node.js timers behind the maintenance {@link Clock} port; unref'd, so they never pin the app. */
export const systemMaintenanceClock: Clock = {
  setInterval(callback: () => void, ms: number): unknown {
    const timer = setInterval(callback, ms)
    timer.unref?.()
    return timer
  },
  clearInterval(handle: unknown): void {
    clearInterval(handle as NodeJS.Timeout)
  },
  now(): number {
    return Date.now()
  }
}

function logWith(level: 'info' | 'warn' | 'error', message: string, error?: unknown): void {
  if (error === undefined) {
    logger[level](message)
    return
  }
  // Pass the error object through as an argument (never interpolate it) so electron-log keeps the
  // stack and the message stays English-only.
  logger[level](message, error)
}

/** The maintenance {@link Logger} port backed by `electron-log`. */
export const appBackupMaintenanceLogger: Logger = {
  info(message: string): void {
    logWith('info', message)
  },
  warn(message: string, error?: unknown): void {
    logWith('warn', message, error)
  },
  error(message: string, error?: unknown): void {
    logWith('error', message, error)
  }
}

/** Options the app may override; everything else uses the maintenance defaults (03:00, verify 3). */
export interface AppBackupMaintenanceOptions {
  readonly verifyNewest?: number
  readonly hour?: number
  readonly minute?: number
  readonly keepLast?: number
  readonly keepWeeklyDays?: number
  /** Extra state subscriber, for example the Data Platform page's IPC bridge. */
  readonly onState?: (state: BackupMaintenanceState) => void
}

/** One maintenance instance per profile; `null` while it is not running. */
let current: BackupMaintenance | null = null
const listeners = new Set<(state: BackupMaintenanceState) => void>()

/**
 * How the app resolves the backup store of the current profile.
 *
 * Registered by the composition root (`src/main/ipc/data-platform.ts`) once the data-platform
 * service exists, so modules that only know the vault lifecycle (profile switch, quit) can re-arm
 * the job without importing the IPC layer. It is a factory rather than a store instance because the
 * store is built lazily and carries the live vault encryption.
 */
type BackupStoreProvider = () => BackupStore | null
let storeProvider: BackupStoreProvider | null = null

/** Registers how the app finds the profile's backup store (composition root only). */
export function setBackupMaintenanceStoreProvider(provider: BackupStoreProvider | null): void {
  storeProvider = provider
}

/**
 * Why the maintenance loop is intentionally not running.
 *
 * `vault-locked` covers a locked **and** an uninitialized vault (both mean "no backup key yet"); the
 * `database-not-ready` case is the short window after an account switch when the profile database is
 * still being reopened. Both are paused states the UI can explain — never a maintenance failure.
 */
export type BackupMaintenancePausedReason = 'vault-locked' | 'database-not-ready'

/** Whether the profile currently satisfies the maintenance preconditions. */
export type BackupMaintenanceReadiness =
  | { readonly ready: true; readonly reason: null }
  | { readonly ready: false; readonly reason: BackupMaintenancePausedReason }

type BackupMaintenanceReadinessProvider = () => BackupMaintenanceReadiness

let readinessProvider: BackupMaintenanceReadinessProvider | null = null
/** Why the loop is paused instead of running; `null` while running or after an explicit stop. */
let pausedReason: BackupMaintenancePausedReason | null = null

/**
 * Registers the profile-readiness predicate (composition root only).
 *
 * The running app registers the same "database ready + vault unlocked" condition the rest of the
 * background jobs use. Without a provider (unit tests / alternate compositions that own no vault)
 * the job starts unconditionally, so the store contract alone still decides.
 */
export function setBackupMaintenanceReadinessProvider(
  provider: BackupMaintenanceReadinessProvider | null
): void {
  readinessProvider = provider
}

/** Reads the registered readiness predicate; an absent provider means "ready". */
function readProfileReadiness(): BackupMaintenanceReadiness {
  const provider = readinessProvider
  if (provider === null) return { ready: true, reason: null }
  try {
    const readiness = provider()
    if (!readiness.ready) {
      // A reason the UI can show is mandatory for a paused profile; fall back to the vault gate.
      return { ready: false, reason: readiness.reason ?? 'vault-locked' }
    }
    return { ready: true, reason: null }
  } catch (error) {
    // A failing readiness probe must not fail the job (or spam `[error]`): treat it as not ready.
    logger.warn(
      `${BACKUP_MAINTENANCE_LOG_TAG} Failed to read the profile readiness; the job stays paused:`,
      error
    )
    return { ready: false, reason: 'database-not-ready' }
  }
}

/**
 * Records the paused state and logs it once per transition (information only, never `[error]`).
 *
 * A locked profile is a normal lifecycle state: the unlock path calls `startProfileBackupMaintenance()`
 * again and clears the reason.
 */
function pauseUntilProfileReady(reason: BackupMaintenancePausedReason): void {
  if (pausedReason === reason) return
  pausedReason = reason
  logger.info(
    `${BACKUP_MAINTENANCE_LOG_TAG} Backup maintenance is paused (${reason}); it starts automatically when the profile is usable`
  )
}

function notifyListeners(state: BackupMaintenanceState): void {
  for (const listener of [...listeners]) {
    try {
      listener(state)
    } catch (error) {
      logger.warn(`${BACKUP_MAINTENANCE_LOG_TAG} State listener failed:`, error)
    }
  }
}

/**
 * Builds a maintenance job for `store` with the real clock/logger. Exposed separately from
 * {@link startBackupMaintenance} so tests and alternate compositions can own the instance.
 */
export function createAppBackupMaintenance(
  store: BackupStore,
  options: AppBackupMaintenanceOptions = {}
): BackupMaintenance {
  return new BackupMaintenance({
    store,
    clock: systemMaintenanceClock,
    logger: appBackupMaintenanceLogger,
    onState: (state) => {
      options.onState?.(state)
      notifyListeners(state)
    },
    verifyNewest: options.verifyNewest,
    hour: options.hour,
    minute: options.minute,
    keepLast: options.keepLast,
    keepWeeklyDays: options.keepWeeklyDays
  })
}

/** Whether a maintenance job currently owns the schedule. */
export function isBackupMaintenanceRunning(): boolean {
  return current !== null
}

/**
 * Starts the profile's maintenance job (idempotent). Resolves with the post-startup state; the
 * startup cycle's failures are reported in that state, never thrown.
 */
export async function startBackupMaintenance(
  store: BackupStore,
  options: AppBackupMaintenanceOptions = {}
): Promise<BackupMaintenanceState> {
  if (current !== null) return current.getState()
  const maintenance = createAppBackupMaintenance(store, options)
  current = maintenance
  logger.info(`${BACKUP_MAINTENANCE_LOG_TAG} Starting the background backup maintenance job`)
  await maintenance.start()
  return maintenance.getState()
}

/** Stops scheduling and waits for the in-flight cycle; safe to call when not running. */
export async function stopBackupMaintenance(): Promise<void> {
  const maintenance = current
  current = null
  // An explicit stop (lock / profile switch / quit) is not a paused profile state: the next start
  // re-evaluates readiness and reports a fresh pause reason if the profile is still not usable.
  pausedReason = null
  if (maintenance === null) return
  await maintenance.stop()
  logger.info(`${BACKUP_MAINTENANCE_LOG_TAG} Stopped the background backup maintenance job`)
}

/** Current state for the status UI, or `null` while maintenance is not running. */
export function getBackupMaintenanceState(): BackupMaintenanceState | null {
  return current === null ? null : current.getState()
}

/**
 * Why the loop is paused instead of running, or `null` while it is running / explicitly stopped.
 *
 * The status DTO reports this instead of `lastError` for a locked/uninitialized profile: the loop was
 * never started, so there is no failed cycle to report.
 */
export function getBackupMaintenancePausedReason(): BackupMaintenancePausedReason | null {
  return current === null ? pausedReason : null
}

/** Runs the cycle on demand (UI "run now"); resolves `null` when maintenance is not started. */
export async function runBackupMaintenanceNow(): Promise<BackupMaintenanceState | null> {
  if (current === null) return null
  return current.runNow()
}

/**
 * Starts the job for the registered profile store (vault unlocked).
 *
 * This is the high-level entry point the app lifecycle uses; it is idempotent (a second call
 * returns the running job's state without starting another cycle), never rejects, and resolves
 * `null` when no store provider has been registered yet **or when the profile is not usable** (a
 * locked/uninitialized vault, a database that is still opening). The latter is a paused state
 * reported through {@link getBackupMaintenancePausedReason}, not a failed cycle: the unlock path
 * calls this again and arms the loop once the profile is ready.
 */
export async function startProfileBackupMaintenance(): Promise<BackupMaintenanceState | null> {
  // A pristine build has no backup store, so the lifecycle hooks call this entry point but nothing
  // is ever armed: no background verification/retention cycle runs over a subsystem that edition
  // does not ship.
  if (IS_PRISTINE_BUILD) return null
  if (current !== null) return current.getState()
  const readiness = readProfileReadiness()
  if (!readiness.ready) {
    // Never start a cycle that would immediately throw `vault-locked`, and never log it as an
    // error: a locked profile is a paused lifecycle state, not a maintenance failure.
    pauseUntilProfileReady(readiness.reason)
    return null
  }
  const provider = storeProvider
  if (provider === null) {
    logger.warn(
      `${BACKUP_MAINTENANCE_LOG_TAG} No backup store provider is registered; the maintenance job was not started`
    )
    return null
  }
  let store: BackupStore | null
  try {
    store = provider()
  } catch (error) {
    logger.error(`${BACKUP_MAINTENANCE_LOG_TAG} Failed to resolve the backup store:`, error)
    return null
  }
  if (store === null) {
    logger.warn(
      `${BACKUP_MAINTENANCE_LOG_TAG} The backup store is not available; the maintenance job was not started`
    )
    return null
  }
  try {
    pausedReason = null
    return await startBackupMaintenance(store)
  } catch (error) {
    // A job that could not even be constructed is logged; the app lifecycle must keep working.
    logger.error(`${BACKUP_MAINTENANCE_LOG_TAG} Failed to start the maintenance job:`, error)
    return null
  }
}

/** Stops the job (vault lock / profile switch / quit); idempotent and never rejects. */
export async function stopProfileBackupMaintenance(): Promise<void> {
  try {
    await stopBackupMaintenance()
  } catch (error) {
    logger.warn(`${BACKUP_MAINTENANCE_LOG_TAG} Failed to stop the maintenance job:`, error)
  }
}

/**
 * Re-arms the job after a successful account/profile switch.
 *
 * The switch stops the loop while the account data space is swapped; the backup store itself is
 * machine-level and stays valid, so the loop can be started again for the new data space.
 */
export async function restartProfileBackupMaintenance(): Promise<void> {
  await stopProfileBackupMaintenance()
  await startProfileBackupMaintenance()
}

/** Subscribes to state changes; returns an unsubscribe function. */
export function onBackupMaintenanceState(
  listener: (state: BackupMaintenanceState) => void
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
