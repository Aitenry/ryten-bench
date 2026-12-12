/**
 * Database storage wrapper: encrypted-at-rest PGlite or legacy nodefs.
 *
 * The application's single database can now be opened in two layouts:
 *
 * - **encrypted** (when a database key derived from the unlocked vault is installed): PGlite runs
 *   on an in-memory filesystem and the only bytes on disk are one encrypted snapshot
 *   (`<dataDir>/pglite-snapshot.bin`, see `../data-platform/vault/encrypted-fs/`). Locking the
 *   screen flushes a snapshot but never closes the database, so in-flight AI turns and scheduled
 *   jobs keep running.
 * - **legacy nodefs** (no vault / no key): the previous behaviour, `new PGlite(dataDir)`, unchanged.
 *
 * This class is Electron-free so the whole lifecycle can be unit-tested under plain Node (the
 * Electron-facing facade lives in `loading.ts`).
 *
 * ## Durability policy
 *
 * The encrypted store only becomes durable when a snapshot is written. The wrapper:
 * - takes a snapshot on demand (`flushSnapshot()`), used on lock, after migrations and on quit;
 * - debounces a snapshot after committed writes: statements that modify data are detected through a
 *   transparent client proxy, and any successful autocommit write or completed transaction starts a
 *   trailing timer (`snapshotDebounceMs`). Snapshots are serialized by `EncryptedPGlite.snapshot()`,
 *   so overlapping flushes cannot corrupt the file;
 * - writes the final snapshot in `close()`.
 *
 * A process crash loses at most the writes since the last successful snapshot; the snapshot file
 * itself is never torn (temp file -> fsync -> rename).
 */
import { mkdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { EncryptedPGlite, type SnapshotStats } from '../data-platform/vault/encrypted-fs/index.ts'
import { VaultError } from '../data-platform/vault/errors.ts'
import {
  DATABASE_KEY_REQUIRED_MESSAGE,
  ensureEncryptedDatabaseStorage,
  requiresDatabaseKey
} from './encrypted-migration.ts'
import { withDeferredSealCriticalSection } from '../lock/critical-section.ts'

/** Default trailing debounce of the write-triggered snapshot (10 s). */
export const DEFAULT_SNAPSHOT_DEBOUNCE_MS = 10_000

/** Minimal logger surface so this module keeps no Electron import. */
export interface DatabaseStoreLogger {
  info(message: string): void
  warn(message: string, error?: unknown): void
}

export interface DatabaseStoreOptions {
  /** Directory that holds either the nodefs cluster or the encrypted snapshot. */
  readonly dataDir: string
  /**
   * 32-byte database snapshot key derived from the vault master key, or `null` for the legacy
   * nodefs layout (no vault).
   */
  readonly key: Buffer | null
  /**
   * Trailing debounce for a snapshot after a committed write, in milliseconds. Defaults to
   * {@link DEFAULT_SNAPSHOT_DEBOUNCE_MS}; `0` disables the automatic policy (tests flush explicitly).
   */
  readonly snapshotDebounceMs?: number
  readonly logger?: DatabaseStoreLogger
}

export interface FlushSnapshotOptions {
  /**
   * Upper bound for the caller (the snapshot keeps running and is awaited by the next flush/close).
   * The lock path uses this so a slow snapshot can never hold the at-rest transition forever.
   */
  readonly timeoutMs?: number
}

/** Statements that modify the database and therefore make a new snapshot worthwhile. */
const WRITE_STATEMENT_RE =
  /^\s*(?:\/\*[\s\S]*?\*\/\s*)?(insert|update|delete|merge|create|alter|drop|truncate|comment|grant|revoke|copy|vacuum|reindex|cluster|refresh|call|do|set|reset|import|notify)\b/i

/** True when executing this statement may change the database. Non-string descriptors are treated as writes. */
function isWriteStatement(statement: unknown): boolean {
  if (typeof statement === 'string') return WRITE_STATEMENT_RE.test(statement)
  // A non-string query descriptor is rare in this codebase (drizzle passes SQL strings); assuming
  // it writes is conservative — an unnecessary snapshot is harmless, a missed one is not.
  return true
}

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Promise<unknown>).then === 'function'
  )
}

/**
 * Wraps the PGlite client in a transparent proxy that reports committed writes.
 *
 * Only the top-level client is wrapped: inside `client.transaction(callback)` the callback receives
 * PGlite's own transaction client, and the outer promise resolving means the transaction committed.
 */
function instrumentClient(client: PGlite, hooks: { noteCommittedWrite: () => void }): PGlite {
  let transactionDepth = 0
  return new Proxy(client, {
    get(target, property): unknown {
      const value = Reflect.get(target, property, target)
      if (typeof value !== 'function') return value
      if (property === 'query' || property === 'exec') {
        return (...args: unknown[]): unknown => {
          const result = (value as (...callArgs: unknown[]) => unknown).apply(target, args)
          if (!isThenable(result)) return result
          return result.then((resolved) => {
            if (transactionDepth === 0 && isWriteStatement(args[0])) hooks.noteCommittedWrite()
            return resolved
          })
        }
      }
      if (property === 'transaction') {
        return (...args: unknown[]): unknown => {
          transactionDepth += 1
          let result: unknown
          try {
            result = (value as (...callArgs: unknown[]) => unknown).apply(target, args)
          } catch (error) {
            transactionDepth -= 1
            throw error
          }
          if (!isThenable(result)) {
            transactionDepth -= 1
            hooks.noteCommittedWrite()
            return result
          }
          return result.then(
            (resolved) => {
              transactionDepth -= 1
              hooks.noteCommittedWrite()
              return resolved
            },
            (error: unknown) => {
              transactionDepth -= 1
              throw error
            }
          )
        }
      }
      // Methods must keep their receiver: PGlite instances carry private state.
      return (value as (...callArgs: unknown[]) => unknown).bind(target)
    }
  })
}

/**
 * The application database connection: one PGlite client, either the encrypted in-memory engine or
 * the legacy nodefs engine, plus the snapshot lifecycle for the encrypted layout.
 */
export class DatabaseStore {
  readonly dataDir: string
  readonly isEncrypted: boolean
  private readonly encrypted: EncryptedPGlite | null
  private readonly legacy: PGlite | null
  private readonly client: PGlite
  private readonly logger: DatabaseStoreLogger | undefined
  private readonly snapshotDebounceMs: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private lastSnapshotFailure: string | null = null

  private constructor(
    dataDir: string,
    encrypted: EncryptedPGlite | null,
    legacy: PGlite | null,
    options: DatabaseStoreOptions
  ) {
    this.dataDir = dataDir
    this.encrypted = encrypted
    this.legacy = legacy
    this.isEncrypted = encrypted !== null
    this.logger = options.logger
    this.snapshotDebounceMs =
      typeof options.snapshotDebounceMs === 'number' && Number.isFinite(options.snapshotDebounceMs)
        ? Math.max(0, Math.floor(options.snapshotDebounceMs))
        : DEFAULT_SNAPSHOT_DEBOUNCE_MS
    const rawClient: PGlite = encrypted ? encrypted.pg : legacy!
    this.client = encrypted
      ? instrumentClient(rawClient, {
          noteCommittedWrite: () => this.noteCommittedWrite()
        })
      : rawClient
  }

  /**
   * Opens the database in the layout selected by `key`:
   * - `key` present: an existing legacy cluster is migrated first (crash-safe, reverts to it if the
   *   migration cannot be verified), an existing encrypted store is authenticated and loaded;
   * - `key` absent: the legacy nodefs layout. Opening is refused when the directory holds an
   *   encrypted store (or a leftover migration) — writing plaintext over it would destroy data.
   *
   * Opening (and a legacy -> encrypted migration, which can take seconds) registers a deferred-seal
   * critical section: the lock screen's at-rest transition must not drop the vault key while the
   * database is being opened for startup or after a vault unlock.
   */
  static open(options: DatabaseStoreOptions): Promise<DatabaseStore> {
    return withDeferredSealCriticalSection('database-open', () =>
      DatabaseStore.openInternal(options)
    )
  }

  private static async openInternal(options: DatabaseStoreOptions): Promise<DatabaseStore> {
    if (!options || typeof options !== 'object') {
      throw new TypeError('DatabaseStore.open requires an options object')
    }
    if (typeof options.dataDir !== 'string' || options.dataDir.length === 0) {
      throw new TypeError('DatabaseStore.open requires a data directory')
    }
    const key = options.key ?? null
    if (key !== null) {
      await ensureEncryptedDatabaseStorage({
        dataDir: options.dataDir,
        masterKey: key,
        logger: options.logger
      })
      const encrypted = await EncryptedPGlite.open({
        dataDir: options.dataDir,
        masterKey: key
      })
      return new DatabaseStore(options.dataDir, encrypted, null, options)
    }

    // No vault key: an encrypted store (or a half-finished migration) must never be opened as a
    // plaintext nodefs cluster, which would silently create an empty database next to the data.
    if (await requiresDatabaseKey(options.dataDir)) {
      throw new VaultError('locked', DATABASE_KEY_REQUIRED_MESSAGE)
    }
    // Legacy layout: keep the original behaviour (ensure the directory, then open nodefs).
    await mkdir(options.dataDir, { recursive: true })
    const legacy = new PGlite(options.dataDir)
    return new DatabaseStore(options.dataDir, null, legacy, options)
  }

  /** The client every query/migration goes through (proxied for the encrypted layout). */
  getClient(): PGlite {
    if (this.closed) {
      throw new VaultError('locked', 'The database connection is closed')
    }
    return this.client
  }

  /**
   * Whether the connection is still usable.
   *
   * `false` as soon as {@link close} has started: the encrypted layout flushes its final snapshot
   * first, so the engine is already closed while the file write is still running.
   */
  get isOpen(): boolean {
    return !this.closed
  }

  /** Stats of the last successful encrypted snapshot, or `null` for the legacy layout. */
  get lastSnapshot(): SnapshotStats | null {
    return this.encrypted?.lastSnapshot ?? null
  }

  /** English diagnostic of the last failed snapshot; `null` while snapshots succeed. */
  get lastSnapshotError(): string | null {
    return this.lastSnapshotFailure
  }

  /** True when a debounced snapshot timer is armed. */
  get hasPendingSnapshot(): boolean {
    return this.timer !== null
  }

  /**
   * Serializes the current database state into the encrypted snapshot file. No-op for the legacy
   * layout (nodefs is already durable per query).
   *
   * @returns `true` when the snapshot completed (or nothing needed to be done), `false` when the
   * timeout expired first. A snapshot error is logged and `false` returned: callers such as the lock
   * transition must keep going — the previous snapshot is still a safe, complete state.
   */
  async flushSnapshot(options: FlushSnapshotOptions = {}): Promise<boolean> {
    this.cancelPendingSnapshot()
    if (!this.encrypted || this.closed) return true
    const snapshot = this.encrypted
      .snapshot()
      .then((stats) => {
        this.lastSnapshotFailure = null
        this.logger?.info(
          `[Database] Encrypted snapshot ${stats.sequence} written: ${stats.payloadBytes} payload bytes, ${stats.fileBytes} file bytes in ${stats.durationMs} ms`
        )
        return true
      })
      .catch((error: unknown) => {
        this.lastSnapshotFailure = error instanceof Error ? error.message : String(error)
        this.logger?.warn('[Database] Encrypted snapshot failed:', error)
        return false
      })
    const timeoutMs = options.timeoutMs
    if (typeof timeoutMs !== 'number' || timeoutMs <= 0) return snapshot
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        this.logger?.warn(
          `[Database] Encrypted snapshot did not finish within ${timeoutMs} ms; it continues in the background`
        )
        resolve(false)
      }, timeoutMs)
      timer.unref?.()
    })
    try {
      return await Promise.race([snapshot, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * Closes the database. The encrypted layout takes one final snapshot first (data written since
   * the last snapshot becomes durable), then closes the in-memory engine and wipes its key copy.
   */
  async close(): Promise<void> {
    if (this.closed) return
    this.cancelPendingSnapshot()
    this.closed = true
    if (this.encrypted) {
      await this.encrypted.close()
      return
    }
    if (this.legacy) await this.legacy.close()
  }

  /** Arms the trailing snapshot timer after a committed write (no-op for the legacy layout). */
  private noteCommittedWrite(): void {
    if (!this.encrypted || this.closed || this.snapshotDebounceMs <= 0) return
    this.cancelPendingSnapshot()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flushSnapshot()
    }, this.snapshotDebounceMs)
    // Never keep the process (or a test) alive just for a pending snapshot.
    this.timer.unref?.()
  }

  private cancelPendingSnapshot(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
