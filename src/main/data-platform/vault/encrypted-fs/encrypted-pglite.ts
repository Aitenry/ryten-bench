/**
 * Encrypted-at-rest PGlite (prototype, approach B: in-memory database + encrypted snapshots).
 *
 * The database itself runs on PGlite's in-memory filesystem; the only thing written to the user's
 * disk is an encrypted snapshot produced by `PGlite.dumpDataDir('gzip')` and stored through
 * `EncryptedSnapshotFile` (binary vault payload envelope: AES-256-GCM, AAD-bound). On open the
 * snapshot is decrypted and handed to PGlite as `loadDataDir`, which restores the tarball into a
 * fresh in-memory filesystem before Postgres starts (normal crash recovery runs on top of it).
 *
 * ## Why this shape
 *
 * The lock requirement is "screen locks and the profile becomes encrypted at rest **without closing
 * the database**" so in-flight AI turns and scheduled jobs keep running. With this design the data
 * on disk is *always* ciphertext; locking only has to take one final snapshot. No database close, no
 * quiesce, no custom virtual filesystem (PGlite's custom-FS API is explicitly documented as unstable
 * and has known path-handling bugs; see the research notes in `README.md`).
 *
 * ## Durability model
 *
 * A snapshot is a *crash-consistent image of the in-memory filesystem* at the moment
 * `dumpDataDir()` walks it. `dumpDataDir` traverses the FS and builds the tarball synchronously in
 * the calling JS turn, so no query can interleave half-way; the gzip step is the first async part.
 *
 * - `close()` takes one final snapshot and then closes the database;
 * - `snapshot()` can be called at any time the caller knows is safe (after a committed unit of
 *   work, or on a debounce), and is the only way data becomes durable;
 * - a process crash loses **every write since the last successful snapshot**. It never corrupts the
 *   snapshot: writes are atomic (temp file -> fsync -> rename), so a crash during a snapshot leaves
 *   the previous snapshot intact.
 *
 * This is a deliberate trade-off against a custom block-level encrypted filesystem: the crash
 * window is the snapshot interval, but there is zero dependency on PGlite internals beyond the
 * documented `dumpDataDir`/`loadDataDir` pair.
 */
import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { PGlite, type PGliteOptions } from '@electric-sql/pglite'
import { VaultError, describeError } from '../errors.ts'
import { ENCRYPTED_SNAPSHOT_FILE, EncryptedSnapshotFile, assertMasterKey } from './snapshot-file.ts'

/** How the restored tarball is handed to PGlite; keep in sync with `dumpDataDir('gzip')`. */
const SNAPSHOT_BLOB_TYPE = 'application/x-gzip'

/** PGlite options a caller may forward; the data directory is owned by this layer. */
export type EncryptedPGliteEngineOptions = Omit<PGliteOptions, 'dataDir' | 'fs' | 'loadDataDir'>

export interface EncryptedPGliteOptions {
  /** Directory that holds the encrypted snapshot file. */
  readonly dataDir: string
  /** 32-byte vault master key. The caller owns and wipes it. */
  readonly masterKey: Buffer
  /** Override the snapshot file name (defaults to `pglite-snapshot.bin`). */
  readonly snapshotFileName?: string
  /** Options forwarded to PGlite (extensions, parsers, relaxedDurability, ...). */
  readonly engineOptions?: EncryptedPGliteEngineOptions
  /** Take a final snapshot during `close()` (default `true`; disable only for a deliberate discard). */
  readonly snapshotOnClose?: boolean
}

export interface SnapshotStats {
  /** 1-based snapshot number for this instance. */
  readonly sequence: number
  /** Bytes encrypted and written (gzipped pgdata tarball). */
  readonly payloadBytes: number
  /** Bytes on disk (plaintext header + base64url envelope, so larger than the payload). */
  readonly fileBytes: number
  /** Time spent building the tarball (`dumpDataDir`). */
  readonly dumpMs: number
  /** Time spent encrypting and atomically writing the snapshot. */
  readonly writeMs: number
  /** Total wall time of the snapshot operation. */
  readonly durationMs: number
  /** ISO timestamp of completion. */
  readonly completedAt: string
}

/** Resolved snapshot path for a data directory (also useful for backup/exclusion checks). */
export function snapshotPathFor(
  dataDir: string,
  snapshotFileName = ENCRYPTED_SNAPSHOT_FILE
): string {
  return join(dataDir, snapshotFileName)
}

/**
 * An in-memory PGlite database whose only on-disk representation is one encrypted snapshot.
 *
 * Typical lifecycle:
 *
 * ```ts
 * const db = await EncryptedPGlite.open({ dataDir, masterKey })
 * await migrate(drizzle(db.pg), { migrationsFolder })
 * await db.snapshot()               // make migrations + seeding durable
 * await db.pg.query(...)            // normal work; nothing is written until snapshot()
 * await db.close()                  // final snapshot + close
 * ```
 */
export class EncryptedPGlite {
  private readonly snapshotFile: EncryptedSnapshotFile
  private readonly engine: PGlite
  private readonly snapshotOnClose: boolean
  private chain: Promise<void> = Promise.resolve()
  private sequence = 0
  private closed = false
  private last: SnapshotStats | null = null

  private constructor(
    snapshotFile: EncryptedSnapshotFile,
    engine: PGlite,
    snapshotOnClose: boolean
  ) {
    this.snapshotFile = snapshotFile
    this.engine = engine
    this.snapshotOnClose = snapshotOnClose
  }

  /**
   * Opens (or creates) the encrypted database.
   *
   * Failure modes:
   * - no snapshot on disk -> a fresh empty in-memory database is created (the caller runs migrations
   *   and then `snapshot()`; the first snapshot is what binds the profile to the key);
   * - snapshot present but the key is wrong / the file was tampered with -> `VaultError` with
   *   `decryption-failed`, thrown **before** PGlite is instantiated and before anything is written;
   * - snapshot decrypts but is not a usable PGlite tarball -> `VaultError` with `container-corrupt`.
   */
  static async open(options: EncryptedPGliteOptions): Promise<EncryptedPGlite> {
    if (!options || typeof options !== 'object') {
      throw new VaultError('invalid-argument', 'EncryptedPGlite.open requires an options object')
    }
    if (typeof options.dataDir !== 'string' || options.dataDir.length === 0) {
      throw new VaultError('invalid-argument', 'EncryptedPGlite.open requires a data directory')
    }
    assertMasterKey(options.masterKey)
    await mkdir(options.dataDir, { recursive: true })
    const snapshotFile = new EncryptedSnapshotFile({
      filePath: snapshotPathFor(options.dataDir, options.snapshotFileName),
      masterKey: options.masterKey
    })
    await snapshotFile.removeStaleTemps()

    let engine: PGlite
    if (await snapshotFile.exists()) {
      const payload = await snapshotFile.read()
      // Copy into a plain ArrayBuffer view: Node's Buffer is a Uint8Array view that may be a slice
      // of a larger pool, and Blob must see exactly the payload bytes.
      const bytes = new Uint8Array(payload)
      const blob = new Blob([bytes], { type: SNAPSHOT_BLOB_TYPE })
      try {
        engine = await PGlite.create({
          ...(options.engineOptions ?? {}),
          loadDataDir: blob
        })
      } catch (error) {
        throw new VaultError(
          'container-corrupt',
          `The decrypted PGlite snapshot could not be loaded: ${describeError(error)}`
        )
      }
    } else {
      engine = await PGlite.create({ ...(options.engineOptions ?? {}) })
    }
    return new EncryptedPGlite(snapshotFile, engine, options.snapshotOnClose !== false)
  }

  /**
   * Cheap filesystem check used by the integration layer to decide between "existing encrypted
   * profile" and "first run / migrate from the plaintext nodefs directory". Authenticates nothing.
   */
  static async snapshotExists(
    dataDir: string,
    snapshotFileName = ENCRYPTED_SNAPSHOT_FILE
  ): Promise<boolean> {
    try {
      const info = await stat(snapshotPathFor(dataDir, snapshotFileName))
      return info.isFile() && info.size > 0
    } catch {
      return false
    }
  }

  /** The underlying PGlite client (in-memory filesystem). */
  get pg(): PGlite {
    this.requireOpen()
    return this.engine
  }

  /** Absolute path of the encrypted snapshot file. */
  get filePath(): string {
    return this.snapshotFile.filePath
  }

  get isClosed(): boolean {
    return this.closed
  }

  /** Stats of the last successful snapshot, or `null` if none has completed yet. */
  get lastSnapshot(): SnapshotStats | null {
    return this.last
  }

  /**
   * Serializes, encrypts and atomically writes the current database state.
   *
   * Concurrent calls are serialized: the returned promise resolves after this call's snapshot, and
   * a following snapshot always observes the database state at the time it starts its dump.
   */
  snapshot(): Promise<SnapshotStats> {
    const next = this.chain.then(() => this.runSnapshot())
    // Keep the chain alive after failures so a transient error does not wedge later snapshots.
    this.chain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  /**
   * Final snapshot (unless disabled) followed by closing the in-memory database.
   *
   * If the final snapshot fails the database is still closed, and the snapshot error is rethrown:
   * the caller must decide whether that was acceptable (the previous snapshot is still safe).
   * Closing twice is a no-op.
   */
  async close(): Promise<void> {
    if (this.closed) return
    let failure: unknown = null
    if (this.snapshotOnClose) {
      try {
        await this.snapshot()
      } catch (error) {
        failure = error
      }
    }
    this.closed = true
    try {
      await this.engine.close()
    } catch (error) {
      if (failure === null) failure = error
    } finally {
      // The snapshot file holds its own copy of the vault key; wipe it once the database is closed.
      this.snapshotFile.dispose()
    }
    if (failure !== null) throw failure
  }

  private async runSnapshot(): Promise<SnapshotStats> {
    this.requireOpen()
    const startedAt = performance.now()
    const dumpStartedAt = performance.now()
    const dump = await this.engine.dumpDataDir('gzip')
    const dumpMs = performance.now() - dumpStartedAt
    const payload = new Uint8Array(await dump.arrayBuffer())
    const writeStartedAt = performance.now()
    const written = await this.snapshotFile.write(payload)
    const writeMs = performance.now() - writeStartedAt
    const stats: SnapshotStats = {
      sequence: this.sequence + 1,
      payloadBytes: written.payloadBytes,
      fileBytes: written.fileBytes,
      dumpMs: round(dumpMs),
      writeMs: round(writeMs),
      durationMs: round(performance.now() - startedAt),
      completedAt: new Date().toISOString()
    }
    this.sequence = stats.sequence
    this.last = stats
    return stats
  }

  private requireOpen(): void {
    if (this.closed) {
      throw new VaultError('locked', 'The encrypted PGlite instance is closed')
    }
  }
}

/** Rounds a duration to one decimal place for logs/tests. */
function round(value: number): number {
  return Math.round(value * 10) / 10
}
