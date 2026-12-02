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
 * itself. `src/main/ipc/data-platform.ts` registers the backup-store provider once and calls
 * `startProfileBackupMaintenance()` after a successful vault unlock; the vault lock handler and the
 * app lifecycle (`lifecycle.ts`, `profiles/live.ts`) call `stopProfileBackupMaintenance()` /
 * `restartProfileBackupMaintenance()`. `runBackupMaintenanceNow()` backs a "run maintenance now"
 * action. All entry points are idempotent, so overlapping lifecycle events cannot start two loops.
 */
import logger from 'electron-log'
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
  if (maintenance === null) return
  await maintenance.stop()
  logger.info(`${BACKUP_MAINTENANCE_LOG_TAG} Stopped the background backup maintenance job`)
}

/** Current state for the status UI, or `null` while maintenance is not running. */
export function getBackupMaintenanceState(): BackupMaintenanceState | null {
  return current === null ? null : current.getState()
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
 * `null` when no store provider has been registered yet. Failures of the startup cycle are reported
 * in the returned state, not thrown.
 */
export async function startProfileBackupMaintenance(): Promise<BackupMaintenanceState | null> {
  if (current !== null) return current.getState()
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
