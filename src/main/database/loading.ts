import * as path from 'path'
import { app } from 'electron'
import type { PGlite } from '@electric-sql/pglite'
import logger from 'electron-log'
import { DatabaseStore, type FlushSnapshotOptions } from './store'
import type { SnapshotStats } from '../data-platform/vault/encrypted-fs/index.ts'
import { getDatabaseEncryptionKey } from './encryption-key'
import { DATABASE_DIR_NAME } from '../storage/account-data'
import { DATABASE_STORE_DETACHED_MESSAGE } from './readiness'

// Note: do not change `logger.transports.file.fileName` inside database modules.
// electron-log is a process-wide singleton; setting it again here (historically to database.log)
// would make the final on-disk file depend on module evaluation order. Configure it centrally
// in src/main/index.ts (main.log) instead.

/**
 * Database data directory (used by the startup flow for backup/rebuild).
 *
 * It must be read **fresh each time** and not computed as a module-level constant: userData is
 * rewritten by `src/main/environment` at the very beginning of startup depending on the
 * environment (dev `ryten-bench-dev`, packaged `ryten-bench`), so a change in module evaluation
 * order would pin the constant to another environment's directory.
 */
export function getDatabaseDir(): string {
  return path.join(app.getPath('userData'), DATABASE_DIR_NAME)
}

/**
 * The application database connection.
 *
 * Two layouts share this facade so every caller (`getDatabaseInstance()`, the ORM, migrations,
 * account switches) keeps working unchanged:
 *
 * - **encrypted at rest**: when a database key derived from the unlocked vault is installed, the
 *   directory holds one encrypted snapshot and PGlite runs in memory. Locking never closes the
 *   database; it only flushes a snapshot and drops the vault master key.
 * - **legacy nodefs**: no vault / no key — the original `new PGlite(dbDir)` behaviour.
 *
 * The store itself is Electron-free and unit-testable (`./store.ts`); this class only resolves the
 * userData path and the in-memory key.
 */
export class Database {
  private store: DatabaseStore | null = null

  constructor() {
    // The constructor does not initialize automatically
  }

  /** Connect to the database (creates the PGlite instance and ensures the data directory exists) */
  async connect(): Promise<void> {
    if (this.store) {
      logger.warn('Database already connected')
      return
    }

    // The path is resolved at this moment (see the note on getDatabaseDir). The key is the
    // purpose-specific subkey derived from the vault master key; `null` keeps the legacy layout.
    const dbDir = getDatabaseDir()
    const key = getDatabaseEncryptionKey()
    this.store = await DatabaseStore.open({
      dataDir: dbDir,
      key,
      logger: {
        info: (message) => logger.info(message),
        warn: (message, error) => logger.warn(message, error)
      }
    })
    if (this.store.isEncrypted) {
      logger.info('Connected to the encrypted-at-rest PGlite database at:', dbDir)
    } else {
      logger.info('Connected to PGLite database at:', dbDir)
    }
  }

  getDatabase(): PGlite {
    if (!this.store) {
      // Single-sourced with `isDatabaseUnavailableError`: a caller racing `close()` must classify
      // this as the normal teardown transition, not as an unexpected database failure (COMBO-05).
      throw new Error(DATABASE_STORE_DETACHED_MESSAGE)
    }
    return this.store.getClient()
  }

  isInitialized(): boolean {
    return this.store !== null
  }

  /**
   * Whether the connection is still usable; `false` as soon as {@link close} has started.
   *
   * The store detaches only after the final snapshot finished, so "an instance is installed" is not
   * the same as "queries can run": readiness checks must use this flag.
   */
  get isOpen(): boolean {
    return this.store !== null && this.store.isOpen
  }

  /** True when the database is encrypted at rest (snapshot layout) rather than the legacy nodefs cluster. */
  get isEncrypted(): boolean {
    return this.store?.isEncrypted ?? false
  }

  /** Stats of the last encrypted snapshot (`null` for the legacy layout or before the first one). */
  get lastSnapshot(): SnapshotStats | null {
    return this.store?.lastSnapshot ?? null
  }

  /** English diagnostic of the last failed encrypted snapshot; `null` while snapshots succeed. */
  get lastSnapshotError(): string | null {
    return this.store?.lastSnapshotError ?? null
  }

  /**
   * Writes the current database state to the encrypted snapshot (no-op for the legacy layout).
   *
   * Used after migrations and on the lock path so committed writes are durable on encrypted disk
   * without closing the database. Returns `false` when a bounded flush timed out (the snapshot keeps
   * running in the background); the previous snapshot remains a safe complete state.
   */
  async flushSnapshot(options: FlushSnapshotOptions = {}): Promise<boolean> {
    if (!this.store) return false
    return this.store.flushSnapshot(options)
  }

  async close(): Promise<void> {
    if (!this.store) {
      logger.warn('Database not initialized, nothing to close')
      return
    }

    // For the encrypted layout close() takes the final snapshot before releasing the in-memory
    // engine; that is the "flush on quit" durability point.
    await this.store.close()
    logger.info('Database connection closed.')
    this.store = null
  }
}

/**
 * Factory function - creates and connects the database.
 * Table structure is applied by `runMigrations()` from the drizzle migration files (see ./orm.ts);
 * this class only manages the connection lifecycle.
 */
export async function createDatabase(): Promise<Database> {
  const database = new Database()
  await database.connect()
  return database
}
