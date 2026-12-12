/**
 * Single readiness guard for database work that is optional while the profile is unavailable.
 *
 * Two situations are normal, not failures:
 *
 * - **the profile is locked** (legacy layout closes the database for the lock screen; the encrypted
 *   layout keeps it open but startup may still be parked at the vault gate);
 * - **startup has not finished / was interrupted** before a database instance was installed.
 *
 * Background polls, plugin `ensureSchema` bootstraps and diagnostic IPC handlers used to call
 * `getDatabaseInstance()`/`withOrm()` and log one error per call ("Database has not been initialized
 * yet."), which produced a wall of errors and unhandled rejections after a failed startup. This
 * guard lets those callers answer with an empty/neutral value and at most one debug line, while a
 * genuine database error is still logged at error level and rethrown.
 *
 * Electron-free so it can be unit-tested under plain Node.
 */
import { VaultError } from '../data-platform/vault/errors.ts'
import { DATABASE_KEY_REQUIRED_MESSAGE } from './encrypted-migration.ts'

/** Message used by `getDatabaseInstance()` when no instance is available. */
export const DATABASE_NOT_INITIALIZED_MESSAGE = 'Database has not been initialized yet.'

/**
 * Message used by `Database.getDatabase()` after `Database.close()` detached the store.
 *
 * It is the same "no connection available right now" transition as
 * {@link DATABASE_NOT_INITIALIZED_MESSAGE}, but it is thrown from a different layer (the connection
 * object still exists, its store was released after the final snapshot). Both literals are
 * defined here so the classifier and the throw site cannot drift apart (COMBO-05).
 */
export const DATABASE_STORE_DETACHED_MESSAGE = 'Database not initialized. Call connect() first.'

/** Minimal logger surface (electron-log's debug/error accept an error object as second argument). */
export interface DatabaseReadinessLogger {
  debug(message: string, error?: unknown): void
  error(message: string, error?: unknown): void
}

/**
 * True when the error only says "no database connection is available right now" (locked profile,
 * startup not finished, connection closed/detached during teardown). Callers should stay quiet for
 * these.
 */
export function isDatabaseUnavailableError(error: unknown): boolean {
  if (error instanceof VaultError && error.code === 'locked') return true
  if (!(error instanceof Error)) return false
  return (
    error.message === DATABASE_NOT_INITIALIZED_MESSAGE ||
    error.message === DATABASE_STORE_DETACHED_MESSAGE
  )
}

/**
 * True when opening the database failed because the directory is encrypted at rest and the vault
 * key is not installed. This is recoverable: the caller must re-arm the vault unlock gate instead
 * of marking initialization as permanently failed.
 */
export function isDatabaseKeyRequiredError(error: unknown): boolean {
  return (
    error instanceof VaultError &&
    error.code === 'locked' &&
    error.message === DATABASE_KEY_REQUIRED_MESSAGE
  )
}

export interface DatabaseReadinessGuardOptions<T> {
  /** Operation name, used for logs (e.g. `global-time-zones.ensureSchema`). */
  op: string
  /** Cheap, synchronous readiness probe (`isDatabaseReady` in production). */
  isReady: () => boolean
  /** The actual database work. Only called when the probe reports ready. */
  run: () => Promise<T>
  /** Neutral value returned while the database is unavailable. */
  fallback: T
  logger?: DatabaseReadinessLogger
}

/**
 * Runs `run` only when the database is ready; otherwise returns `fallback` with a debug log.
 *
 * A race is covered too: the probe can be true and the connection can close before the query runs
 * (lock screen going up). That case is recognised by {@link isDatabaseUnavailableError}; any other
 * error keeps the previous semantics (logged at error level and rethrown) so real failures are not
 * silently swallowed.
 */
export async function runDatabaseReadinessGuarded<T>(
  options: DatabaseReadinessGuardOptions<T>
): Promise<T> {
  const { op, isReady, run, fallback, logger } = options
  let ready = false
  try {
    ready = isReady()
  } catch {
    // Treat a broken probe as "unavailable": the guard must never make an optional path fail.
    ready = false
  }
  if (!ready) {
    logger?.debug(`[Database] ${op} skipped: the local profile is unavailable (locked/starting)`)
    return fallback
  }
  try {
    return await run()
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      logger?.debug(
        `[Database] ${op} skipped: the database became unavailable (locked/starting)`,
        error
      )
      return fallback
    }
    logger?.error(`[Database] ${op} failed:`, error)
    throw error
  }
}
