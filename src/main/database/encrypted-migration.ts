/**
 * Crash-safe migration from the legacy nodefs PGlite cluster to the encrypted-at-rest store.
 *
 * The encrypted store (see `../data-platform/vault/encrypted-fs/`) keeps the whole database in one
 * encrypted snapshot file inside the same `<userData>/RytenBenchDB` directory. Upgrading a profile
 * therefore has to replace a real PGDATA directory with that snapshot without ever losing the only
 * copy of the data.
 *
 * ## State machine
 *
 * ```
 *   legacy cluster (PG_VERSION, nodefs)
 *        │ 1. open legacy, dumpDataDir('gzip'), close
 *        │ 2. write the dump as an encrypted snapshot into a staging sibling
 *        │ 3. verify: reopen the staging store, authenticate it, run an integrity query
 *        ▼
 *   verified staging store
 *        │ 4. rename RytenBenchDB            -> RytenBenchDB.legacy-<stamp>   (kept, not deleted)
 *        │ 5. rename RytenBenchDB.enc-migrating-<stamp> -> RytenBenchDB
 *        │ 6. write the version marker inside the new directory
 *        ▼
 *   encrypted store
 * ```
 *
 * ## Crash guarantees
 *
 * Every step either leaves the legacy cluster at its working path or leaves a **verified** staging
 * store that can be promoted, so a crash can never strand the database without a usable copy:
 *
 * | Crash point                              | On-disk state                                         | Next start                                             |
 * | ---------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ |
 * | during dump / staging write / verify     | legacy cluster untouched + partial staging sibling    | staging is discarded, migration retried                |
 * | after staging verified, before rename 4  | legacy cluster untouched + verified staging sibling   | staging is discarded, migration retried                |
 * | after rename 4, before rename 5          | no working dir; legacy sibling + verified staging     | staging is promoted (legacy sibling kept)              |
 * | after rename 5, before marker 6          | encrypted store; legacy sibling; no marker            | store opens normally, marker is written                |
 * | after marker 6                           | encrypted store + marker + legacy sibling             | normal                                                 |
 *
 * `recoverInterruptedMigration` implements the "next start" column and is idempotent.
 *
 * ## Reversibility
 *
 * The legacy directory is renamed aside and never deleted, so the previous layout can be restored
 * manually by removing the encrypted directory and renaming `RytenBenchDB.legacy-<stamp>` back.
 * It remains plaintext on disk; the design docs record that as a known limitation of the upgrade.
 *
 * This module is Electron-free: the caller passes the data directory and the 32-byte database
 * snapshot key, which keeps the whole migration unit-testable under plain Node.
 */
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { fsyncDirectoryBestEffort, writeFileAtomic } from '../data-platform/vault/atomic-file.ts'
import {
  ENCRYPTED_SNAPSHOT_FILE,
  EncryptedPGlite,
  EncryptedSnapshotFile,
  assertMasterKey
} from '../data-platform/vault/encrypted-fs/index.ts'
import { VaultError, describeError } from '../data-platform/vault/errors.ts'

/** File name of the version marker that records a completed migration (no user data). */
export const ENCRYPTED_STORAGE_MARKER_FILE = '.encrypted-profile.json'
/** Marker format version; bump it only if the marker semantics change. */
export const ENCRYPTED_STORAGE_MARKER_VERSION = 1
/** Suffix of the staging sibling created while the encrypted store is built and verified. */
const STAGING_SUFFIX = '.enc-migrating-'
/** Prefix of the sibling that keeps the previous plaintext cluster (never deleted by us). */
const LEGACY_SUFFIX = '.legacy-'

/** Retries for the atomic directory renames (Windows keeps directory handles briefly). */
const RENAME_ATTEMPTS = 8
const RENAME_RETRY_BASE_MS = 80
const RETRYABLE_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])

/** Failure code used when the encrypted store exists but no database key is available. */
export const DATABASE_KEY_REQUIRED_MESSAGE =
  'The database is encrypted at rest; unlock the vault before opening it'

/** Steps observed by the optional `onStep` hook (tests use it to simulate a crash between steps). */
export type MigrationStep =
  | 'staging-created'
  | 'legacy-dumped'
  | 'snapshot-written'
  | 'staging-verified'
  | 'legacy-renamed'
  | 'staging-renamed'
  | 'marker-written'

/** Minimal logger surface; the app passes electron-log, tests may omit it. */
export interface MigrationLogger {
  info(message: string): void
  warn(message: string, error?: unknown): void
}

export interface EncryptedMigrationOptions {
  /** Directory that currently holds the legacy cluster (in production `<userData>/RytenBenchDB`). */
  readonly dataDir: string
  /** 32-byte database snapshot key derived from the vault master key. */
  readonly masterKey: Buffer
  /**
   * Called after each completed step. Throwing here simulates a process crash **after** the step
   * committed (the caller does not catch it in tests); recovery then runs on the next call.
   */
  readonly onStep?: (step: MigrationStep) => void | Promise<void>
  readonly logger?: MigrationLogger
}

/** Result of {@link ensureEncryptedDatabaseStorage}. */
export type EncryptedStorageStatus =
  /** A verified encrypted store is already in place (nothing to do). */
  | 'already-encrypted'
  /** The legacy cluster was migrated in this call. */
  | 'migrated'
  /** An interrupted migration was completed / rolled back in this call. */
  | 'recovered'
  /** No database exists yet; the caller creates a fresh encrypted store. */
  | 'fresh'

export interface EncryptedStorageResult {
  readonly status: EncryptedStorageStatus
  /** Absolute path of the kept plaintext cluster sibling, when one exists. */
  readonly legacyArchive: string | null
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

/** Rename with a short retry for transient Windows handle errors. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  let lastError: unknown = null
  for (let attempt = 0; attempt <= RENAME_ATTEMPTS; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      lastError = error
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (!RETRYABLE_RENAME_CODES.has(code) || attempt === RENAME_ATTEMPTS) break
      await sleep(RENAME_RETRY_BASE_MS * (attempt + 1))
    }
  }
  throw lastError
}

/** A timestamp + random suffix that is unique per attempt and roughly chronological. */
function newStamp(): string {
  const time = new Date().toISOString().replace(/[:.]/g, '-')
  return `${time}-${randomBytes(4).toString('hex')}`
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isFile()
  } catch {
    return false
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

/** True when the working directory contains a PGlite cluster (the legacy plaintext layout). */
export async function legacyClusterExists(dataDir: string): Promise<boolean> {
  return isFile(join(dataDir, 'PG_VERSION'))
}

/** Cheap existence check of the encrypted snapshot file (does not authenticate it). */
export async function encryptedSnapshotExists(dataDir: string): Promise<boolean> {
  const info = await isFile(join(dataDir, ENCRYPTED_SNAPSHOT_FILE))
  if (!info) return false
  try {
    return (await stat(join(dataDir, ENCRYPTED_SNAPSHOT_FILE))).size > 0
  } catch {
    return false
  }
}

/** True when the working directory holds a completed migration marker. */
export async function encryptedStorageMarkerExists(dataDir: string): Promise<boolean> {
  return isFile(join(dataDir, ENCRYPTED_STORAGE_MARKER_FILE))
}

async function readDirectoryNames(parent: string): Promise<string[]> {
  try {
    return await readdir(parent)
  } catch {
    return []
  }
}

/** Sibling staging directories left by a crashed or refused migration. */
async function stagingSiblings(dataDir: string): Promise<string[]> {
  const parent = dirname(dataDir)
  const prefix = `${basename(dataDir)}${STAGING_SUFFIX}`
  const names = await readDirectoryNames(parent)
  return names.filter((name) => name.startsWith(prefix)).map((name) => join(parent, name))
}

/** Sibling directories that keep the previous plaintext cluster. */
async function legacySiblings(dataDir: string): Promise<string[]> {
  const parent = dirname(dataDir)
  const prefix = `${basename(dataDir)}${LEGACY_SUFFIX}`
  const names = (await readDirectoryNames(parent))
    .filter((name) => name.startsWith(prefix))
    .sort()
    .reverse()
  return names.map((name) => join(parent, name))
}

/**
 * True when an interrupted migration left staging/legacy siblings next to `dataDir` (or `dataDir`
 * itself is missing while they exist). Used without a key to refuse opening a plaintext database
 * over a half-migrated store.
 */
export async function hasInterruptedMigrationArtifacts(dataDir: string): Promise<boolean> {
  if (await isDirectory(dataDir)) {
    if (await encryptedSnapshotExists(dataDir)) return true
    if (await legacyClusterExists(dataDir)) return false
  }
  const [staging, legacy] = await Promise.all([stagingSiblings(dataDir), legacySiblings(dataDir)])
  return staging.length > 0 || legacy.length > 0
}

/** True when the caller must provide the database key to touch this directory. */
export async function requiresDatabaseKey(dataDir: string): Promise<boolean> {
  if (await encryptedSnapshotExists(dataDir)) return true
  if (await hasInterruptedMigrationArtifacts(dataDir)) return true
  // An existing encrypted directory with a marker but no snapshot is still an encrypted layout.
  if (await encryptedStorageMarkerExists(dataDir)) return true
  return false
}

/** Writes the version marker inside the encrypted directory (atomic replace). */
async function writeStorageMarker(dataDir: string, migratedFrom: string | null): Promise<void> {
  const body = JSON.stringify(
    {
      version: ENCRYPTED_STORAGE_MARKER_VERSION,
      format: 'pglite-snapshot',
      snapshot: ENCRYPTED_SNAPSHOT_FILE,
      migratedFrom,
      migratedAt: new Date().toISOString()
    },
    null,
    2
  )
  await writeFileAtomic(join(dataDir, ENCRYPTED_STORAGE_MARKER_FILE), `${body}\n`)
}

/** Dumps the legacy cluster and closes it; the dump is a crash-consistent gzipped PGDATA tarball. */
async function dumpLegacyCluster(
  dataDir: string
): Promise<{ payload: Uint8Array; migrations: number | null }> {
  const legacy = new PGlite(dataDir)
  try {
    // Reading the migration counter proves the cluster is readable and gives the verification step
    // something concrete to compare against after the encrypted store is reopened.
    let migrations: number | null = null
    try {
      const result = await legacy.query<{ count: string }>(
        'select count(*)::text as count from drizzle.__drizzle_migrations'
      )
      migrations = Number.parseInt(result.rows[0]?.count ?? '', 10)
      if (!Number.isFinite(migrations)) migrations = null
    } catch {
      // A very old / un-migrated cluster has no drizzle schema: the integrity query falls back to
      // a plain catalog read during verification.
      migrations = null
    }
    const dump = await legacy.dumpDataDir('gzip')
    return { payload: new Uint8Array(await dump.arrayBuffer()), migrations }
  } finally {
    await legacy.close().catch(() => undefined)
  }
}

/**
 * Reopens the staging snapshot with the real key and runs an integrity query. A store that cannot
 * be reopened and queried must never replace the legacy cluster.
 */
async function verifyStagingStore(
  stagingDir: string,
  masterKey: Buffer,
  expectedMigrations: number | null
): Promise<void> {
  let opened: EncryptedPGlite | null = null
  try {
    opened = await EncryptedPGlite.open({ dataDir: stagingDir, masterKey, snapshotOnClose: false })
    if (expectedMigrations !== null) {
      const result = await opened.pg.query<{ count: string }>(
        'select count(*)::text as count from drizzle.__drizzle_migrations'
      )
      const actual = Number.parseInt(result.rows[0]?.count ?? '', 10)
      if (actual !== expectedMigrations) {
        throw new VaultError(
          'container-corrupt',
          `The migrated snapshot has ${actual} migrations, expected ${expectedMigrations}`
        )
      }
    } else {
      // No drizzle schema to compare: a catalog query still proves the tarball loaded and Postgres
      // started on the restored in-memory filesystem.
      await opened.pg.query('select count(*) from pg_catalog.pg_class')
    }
  } catch (error) {
    throw new VaultError(
      'container-corrupt',
      `The encrypted snapshot failed verification: ${describeError(error)}`
    )
  } finally {
    if (opened) await opened.close().catch(() => undefined)
  }
}

/** Layout that is authoritative after recovery, plus whether recovery changed the on-disk state. */
interface RecoveryOutcome {
  readonly layout: 'encrypted' | 'legacy' | 'missing'
  readonly recovered: boolean
}

/**
 * Removes stale staging siblings and, when the working directory is missing but a verified staging
 * store exists, promotes it. Restores a legacy sibling when no verified staging store can be found.
 *
 * @returns the layout that is authoritative after recovery.
 */
async function recoverInterruptedMigration(
  dataDir: string,
  masterKey: Buffer,
  logger?: MigrationLogger
): Promise<RecoveryOutcome> {
  const encrypted = await encryptedSnapshotExists(dataDir)
  const legacy = await legacyClusterExists(dataDir)
  const staging = await stagingSiblings(dataDir)
  const removeStaging = async (): Promise<boolean> => {
    let removed = false
    for (const dir of staging) {
      try {
        await rm(dir, { recursive: true, force: true })
        removed = true
      } catch {
        // Best effort: a leftover staging directory never shadows the authoritative layout.
      }
    }
    return removed
  }

  if (encrypted) {
    // A verified store is in place. Anything still staged is leftover garbage from an earlier
    // attempt (the store only becomes visible after its staging directory was verified and renamed).
    const stagingRemoved = await removeStaging()
    let markerWritten = false
    if (!(await encryptedStorageMarkerExists(dataDir))) {
      try {
        await writeStorageMarker(dataDir, null)
        markerWritten = true
      } catch (error) {
        logger?.warn('[DatabaseMigration] Failed to write the storage marker:', error)
      }
    }
    return { layout: 'encrypted', recovered: stagingRemoved || markerWritten }
  }

  if (legacy) {
    // The legacy cluster is still authoritative: discard incomplete staging attempts and retry.
    return { layout: 'legacy', recovered: await removeStaging() }
  }

  // Neither layout is at the working path. This is either a fresh profile or a crash between the
  // two directory renames. Promote the newest staging store whose snapshot actually authenticates.
  for (const dir of [...staging].reverse()) {
    if (!(await encryptedSnapshotExists(dir))) continue
    try {
      const snapshotFile = new EncryptedSnapshotFile({
        filePath: join(dir, ENCRYPTED_SNAPSHOT_FILE),
        masterKey
      })
      try {
        await snapshotFile.read()
      } finally {
        snapshotFile.dispose()
      }
      if (await isDirectory(dataDir)) {
        // An empty leftover directory must not block the rename; never delete a non-empty one.
        const entries = await readdir(dataDir).catch(() => [])
        if (entries.length > 0) continue
        await rm(dataDir, { recursive: true, force: true })
      }
      await renameWithRetry(dir, dataDir)
      await fsyncDirectoryBestEffort(dirname(dataDir))
      await writeStorageMarker(dataDir, null).catch(() => undefined)
      logger?.info(
        '[DatabaseMigration] Promoted the verified staging store after an interrupted migration'
      )
      return { layout: 'encrypted', recovered: true }
    } catch {
      // Try the next staging candidate; an unreadable one is discarded below.
    }
  }
  for (const dir of staging) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }

  // No verified staging store: put the newest plaintext sibling back so the data stays reachable.
  const legacySiblings_ = await legacySiblings(dataDir)
  const archive = legacySiblings_[0]
  if (archive) {
    if (await isDirectory(dataDir)) {
      const entries = await readdir(dataDir).catch(() => [])
      if (entries.length > 0) return { layout: 'missing', recovered: false }
      await rm(dataDir, { recursive: true, force: true })
    }
    await renameWithRetry(archive, dataDir)
    await fsyncDirectoryBestEffort(dirname(dataDir))
    logger?.warn(
      '[DatabaseMigration] Restored the plaintext cluster after an interrupted migration; it will be migrated again'
    )
    return { layout: 'legacy', recovered: true }
  }
  return { layout: 'missing', recovered: false }
}

/**
 * Ensures the data directory is a verified encrypted store.
 *
 * - already encrypted: returns `already-encrypted` (writes a missing marker);
 * - legacy nodefs cluster: dumps, encrypts into a staging sibling, verifies, renames atomically and
 *   keeps the previous plaintext directory as `RytenBenchDB.legacy-<stamp>`;
 * - interrupted migration: completes it before doing anything else;
 * - nothing on disk: returns `fresh` (the caller creates the empty encrypted store).
 */
export async function ensureEncryptedDatabaseStorage(
  options: EncryptedMigrationOptions
): Promise<EncryptedStorageResult> {
  if (!options || typeof options !== 'object') {
    throw new TypeError('ensureEncryptedDatabaseStorage requires an options object')
  }
  if (typeof options.dataDir !== 'string' || options.dataDir.length === 0) {
    throw new TypeError('ensureEncryptedDatabaseStorage requires a data directory')
  }
  assertMasterKey(options.masterKey)
  const dataDir = options.dataDir
  const masterKey = options.masterKey
  const logger = options.logger
  const emit = async (step: MigrationStep): Promise<void> => {
    if (options.onStep) await options.onStep(step)
  }

  const recovered = await recoverInterruptedMigration(dataDir, masterKey, logger)
  if (recovered.layout === 'encrypted') {
    const legacyArchive = (await legacySiblings(dataDir))[0] ?? null
    return {
      status: recovered.recovered ? 'recovered' : 'already-encrypted',
      legacyArchive
    }
  }

  if (recovered.layout === 'legacy') {
    const stagingDir = `${dataDir}${STAGING_SUFFIX}${newStamp()}`
    const archive = `${dataDir}${LEGACY_SUFFIX}${newStamp()}`
    let legacyRenamed = false
    let stagingPromoted = false
    try {
      await mkdir(stagingDir, { recursive: true })
      await emit('staging-created')

      logger?.info('[DatabaseMigration] Dumping the legacy plaintext database')
      const { payload, migrations } = await dumpLegacyCluster(dataDir)
      await emit('legacy-dumped')

      const snapshotFile = new EncryptedSnapshotFile({
        filePath: join(stagingDir, ENCRYPTED_SNAPSHOT_FILE),
        masterKey
      })
      try {
        await snapshotFile.write(payload)
      } finally {
        snapshotFile.dispose()
      }
      await emit('snapshot-written')

      await verifyStagingStore(stagingDir, masterKey, migrations)
      await emit('staging-verified')

      // From here on the staging store is verified and the only safe source during the swap.
      await renameWithRetry(dataDir, archive)
      legacyRenamed = true
      await fsyncDirectoryBestEffort(dirname(dataDir))
      await emit('legacy-renamed')

      await renameWithRetry(stagingDir, dataDir)
      stagingPromoted = true
      await fsyncDirectoryBestEffort(dirname(dataDir))
      await emit('staging-renamed')

      await writeStorageMarker(dataDir, basename(archive))
      await emit('marker-written')

      logger?.info(
        `[DatabaseMigration] Database encrypted at rest; the previous plaintext cluster is kept at ${archive}`
      )
      return { status: 'migrated', legacyArchive: archive }
    } catch (error) {
      // Before the legacy rename the working directory is still authoritative: discard the staging
      // attempt. After it, leave everything for `recoverInterruptedMigration` on the next start.
      if (!legacyRenamed) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
      }
      if (!stagingPromoted) {
        logger?.warn(
          '[DatabaseMigration] Migration did not complete; the legacy cluster or the verified staging store will be used on the next start:',
          error
        )
      }
      throw error
    }
  }

  // Nothing on disk: the caller opens a fresh encrypted database and snapshots it after migrations.
  return { status: 'fresh', legacyArchive: null }
}
