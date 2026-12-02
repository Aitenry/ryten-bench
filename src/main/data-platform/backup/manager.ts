/**
 * `BackupManager` — the local, versioned backup store of the data platform (RFC §9).
 *
 * Responsibilities:
 * - `create()` takes an immutable snapshot of the selected datasets, writes content-addressed
 *   encrypted chunks into the shared chunk store, then commits an encrypted manifest atomically;
 * - `list()` / `inspect()` answer "what was backed up and how much space does it occupy" for the
 *   UI catalog, without throwing for an individual corrupt backup;
 * - `restore()` verifies every chunk hash and AEAD before returning data, so a tampered or missing
 *   chunk fails the whole restore instead of silently producing wrong data;
 * - `delete()`, `pin()` and `applyRetention()` implement the retention policy (pinned backups are
 *   never removed automatically);
 * - `garbageCollect()` removes chunk files no live manifest references, which is how bytes are
 *   actually reclaimed after deleting backups that shared chunks with others.
 *
 * The manager is dependency-injected and Electron-free: `rootDir`, the `EncryptionPort`, the clock,
 * the id generator and an optional progress hook are all constructor arguments. The composition
 * root (sync/vault layer) builds one with `createFileBackupStore(rootDir, { encryption })` where
 * `encryption` is `createVaultEncryption(unlockedVaultService)`.
 *
 * Layout and manifest/chunk formats are documented in `format.ts`.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import { fsyncDirectoryBestEffort, writeFileAtomic } from '../vault/atomic-file.ts'
import { ChunkStore } from './chunk-store.ts'
import type { EncryptionPort } from './encryption.ts'
import {
  BackupError,
  describeError,
  isBackupError,
  toBackupErrorInfo,
  type BackupErrorInfo
} from './errors.ts'
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  CHUNKS_DIR_NAME,
  MANIFEST_FILE_NAME,
  MAX_MANIFEST_BYTES,
  PIN_MARKER_FILE_NAME,
  STAGING_SUFFIX,
  chunkAad,
  encodeChunkFile,
  hashChunk,
  isChunkHash,
  isSafeBackupId,
  isSafeDatasetId,
  isSafeEntityId,
  manifestAad,
  parseChunkFile,
  parseManifest,
  payloadBytes,
  serializeManifest,
  validateChunkAad,
  type BackupCreateInput,
  type BackupDatasetManifest,
  type BackupManifest,
  type BackupPayload,
  type ChunkPayloadKind
} from './format.ts'

/** Default retention: keep the last ten backups plus one per week for three months. */
export const DEFAULT_KEEP_LAST = 10
export const DEFAULT_KEEP_WEEKLY_DAYS = 90

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Progress event emitted during `create()`. It doubles as the failure-injection seam for tests:
 * throwing from the callback aborts the create exactly like an IO failure would, and the staging
 * directory plus any chunks introduced by the aborted backup are removed.
 */
export interface BackupProgress {
  readonly phase: 'chunk' | 'manifest' | 'commit'
  /** Chunks newly written to the store so far (deduplicated chunks are not counted). */
  readonly chunksWritten: number
  /** Bytes written for those new chunks. */
  readonly bytesWritten: number
  /** Number of datasets processed so far. */
  readonly datasetsWritten: number
}

export interface BackupManagerOptions {
  /** Store root (the backups directory); one subdirectory per backup plus the shared `chunks/`. */
  readonly rootDir: string
  /** AEAD operations backed by the unlocked vault. */
  readonly encryption: EncryptionPort
  /** Injectable clock for `createdAt` and retention ages; defaults to `Date.now`. */
  readonly now?: () => number
  /** Injectable backup id generator (test seam); defaults to a random UUID. */
  readonly generateId?: () => string
  /** Optional progress callback / failure-injection seam for `create()`. */
  readonly onProgress?: (progress: BackupProgress) => void
}

export interface FileBackupStoreOptions {
  readonly encryption: EncryptionPort
  readonly now?: () => number
  readonly generateId?: () => string
  readonly onProgress?: (progress: BackupProgress) => void
}

/** A backup whose encrypted manifest could be read and validated. */
export interface ValidBackupListEntry {
  readonly id: string
  readonly valid: true
  /** A pinned backup is never removed by `applyRetention()`. */
  readonly pinned: boolean
  readonly manifest: BackupManifest
}

/** A backup directory that exists but whose manifest is missing, corrupt or encrypted with a key
 * this vault does not have. The catalog reports it instead of failing the whole list. */
export interface InvalidBackupListEntry {
  readonly id: string
  readonly valid: false
  readonly error: BackupErrorInfo
}

export type BackupListEntry = ValidBackupListEntry | InvalidBackupListEntry

export interface DatasetInspection {
  readonly id: string
  readonly entities: number
  /** Number of unique chunk files this dataset references. */
  readonly chunks: number
  readonly bytesUncompressed: number
  /** On-disk bytes of the unique chunk files this dataset references. */
  readonly bytesStored: number
}

export interface BackupInspection {
  readonly manifest: BackupManifest
  /** Number of unique chunk files referenced by the whole backup. */
  readonly chunkCount: number
  /** On-disk bytes of those unique chunk files (the manifest file itself is not counted). */
  readonly storedBytes: number
  readonly perDataset: readonly DatasetInspection[]
}

/**
 * Exact on-disk usage of the whole backup store, measured by walking the store rather than by
 * summing manifest totals.
 *
 * `manifest.totalStoredBytes` counts the unique chunk files *one backup references*, but chunk files
 * are shared by every backup that contains the same payload. Summing the manifest totals over all
 * backups therefore overstates the store usage; this snapshot walks the actual files instead:
 *
 * - `chunkBytes` / `chunkCount` — every unique `chunks/<prefix>/<hash>.bin` file on disk;
 * - `manifestBytes` — every `manifest.json.enc` file inside a backup directory (including the
 *   manifests of backups that are too corrupt to decrypt, because they still occupy disk);
 * - `totalBytes = chunkBytes + manifestBytes`;
 * - `backupCount` / `invalidCount` — catalog validity, matching `list()`.
 *
 * Pin markers and other stray files are not counted: they are not part of the backup payload and
 * the user-facing "storage used by backups" figure should only report the manifests plus chunks.
 */
export interface BackupStoreUsage {
  readonly totalBytes: number
  readonly chunkBytes: number
  readonly manifestBytes: number
  readonly chunkCount: number
  readonly backupCount: number
  readonly invalidCount: number
}

export interface RestoredEntity {
  readonly entityId: string
  readonly payload: BackupPayload
}

export interface RestoredDataset {
  readonly id: string
  readonly entities: readonly RestoredEntity[]
}

export interface BackupVerification {
  readonly id: string
  readonly chunkCount: number
  readonly storedBytes: number
  readonly totalUncompressedBytes: number
  readonly datasets: readonly DatasetInspection[]
}

export interface DeleteBackupOptions {
  /**
   * Defaults to `true`. A pinned backup is protected; pass `false` only from an explicit user
   * confirmation to delete it anyway.
   */
  readonly keepPinned?: boolean
}

export interface RetentionOptions {
  /** Number of newest unpinned backups to keep; defaults to 10. */
  readonly keepLast?: number
  /** Keep one backup per ISO week for this many days; defaults to 90 (three months). */
  readonly keepWeeklyDays?: number
}

export interface RetentionResult {
  /** Ids deleted by this call, in catalog (newest-first) order. */
  readonly deleted: readonly string[]
  /** Ids retained (newest-first): the last N, the weekly representatives and pinned backups. */
  readonly kept: readonly string[]
}

/** Validates and normalises `create()` input so a malformed snapshot never reaches the disk. */
function normalizeCreateInput(input: unknown): {
  cursor: number
  datasets: Array<{ id: string; entities: Array<{ entityId: string; payload: BackupPayload }> }>
} {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BackupError('invalid-argument', 'create() requires a backup input object')
  }
  const record = input as Record<string, unknown>
  const cursor = record['cursor']
  if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0) {
    throw new BackupError('invalid-argument', 'The backup cursor must be a non-negative integer')
  }
  const datasetsValue = record['datasets']
  if (!Array.isArray(datasetsValue)) {
    throw new BackupError('invalid-argument', 'The backup input must list datasets')
  }
  const seenDatasets = new Set<string>()
  const datasets: Array<{
    id: string
    entities: Array<{ entityId: string; payload: BackupPayload }>
  }> = []
  for (const datasetValue of datasetsValue) {
    if (typeof datasetValue !== 'object' || datasetValue === null || Array.isArray(datasetValue)) {
      throw new BackupError('invalid-argument', 'Every backup dataset must be an object')
    }
    const dataset = datasetValue as Record<string, unknown>
    const id = dataset['id']
    if (!isSafeDatasetId(id)) {
      throw new BackupError('invalid-argument', `Invalid backup dataset id: ${JSON.stringify(id)}`)
    }
    if (seenDatasets.has(id)) {
      throw new BackupError('invalid-argument', `Duplicate backup dataset id: ${id}`)
    }
    seenDatasets.add(id)
    const entitiesValue = dataset['entities']
    if (!Array.isArray(entitiesValue)) {
      throw new BackupError('invalid-argument', `Backup dataset "${id}" must list entities`)
    }
    const seenEntities = new Set<string>()
    const entities: Array<{ entityId: string; payload: BackupPayload }> = []
    for (const entityValue of entitiesValue) {
      if (typeof entityValue !== 'object' || entityValue === null || Array.isArray(entityValue)) {
        throw new BackupError('invalid-argument', `Every entity in "${id}" must be an object`)
      }
      const entity = entityValue as Record<string, unknown>
      const entityId = entity['entityId']
      if (!isSafeEntityId(entityId)) {
        throw new BackupError('invalid-argument', `Invalid entity id in backup dataset "${id}"`)
      }
      if (seenEntities.has(entityId)) {
        throw new BackupError(
          'invalid-argument',
          `Duplicate entity id "${entityId}" in backup dataset "${id}"`
        )
      }
      seenEntities.add(entityId)
      const payload = entity['payload']
      if (typeof payload !== 'string' && !(payload instanceof Uint8Array)) {
        throw new BackupError(
          'invalid-argument',
          `Entity "${entityId}" in "${id}" must have a string or Uint8Array payload`
        )
      }
      entities.push({ entityId, payload: payload as BackupPayload })
    }
    datasets.push({ id, entities })
  }
  return { cursor, datasets }
}

/** ISO-8601 week bucket (`2026-W49`) used to keep one backup per week. */
function isoWeekKey(epochMs: number): string {
  const date = new Date(epochMs)
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const dayNumber = (target.getUTCDay() + 6) % 7
  target.setUTCDate(target.getUTCDate() - dayNumber + 3)
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4))
  const firstDayNumber = (firstThursday.getUTCDay() + 6) % 7
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNumber + 3)
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * DAY_MS))
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

function readNonNegativeOption(value: unknown, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new BackupError('invalid-argument', `${name} must be a non-negative integer`)
  }
  return value
}

export class BackupManager {
  /** Store root; one directory per backup and the shared `chunks/` tree live below it. */
  readonly rootDir: string
  private readonly backupsDir: string
  private readonly chunks: ChunkStore
  private readonly encryption: EncryptionPort
  private readonly now: () => number
  private readonly generateId: () => string
  private readonly onProgress: ((progress: BackupProgress) => void) | undefined

  constructor(options: BackupManagerOptions) {
    const settings = options as BackupManagerOptions
    if (!settings || typeof settings.rootDir !== 'string' || settings.rootDir.length === 0) {
      throw new BackupError('invalid-argument', 'BackupManager requires a store root directory')
    }
    const encryption = settings.encryption
    if (
      !encryption ||
      typeof encryption.isUnlocked !== 'function' ||
      typeof encryption.seal !== 'function' ||
      typeof encryption.open !== 'function'
    ) {
      throw new BackupError('invalid-argument', 'BackupManager requires an EncryptionPort')
    }
    if (settings.now !== undefined && typeof settings.now !== 'function') {
      throw new BackupError('invalid-argument', 'BackupManager now must be a function')
    }
    if (settings.generateId !== undefined && typeof settings.generateId !== 'function') {
      throw new BackupError('invalid-argument', 'BackupManager generateId must be a function')
    }
    this.rootDir = resolve(settings.rootDir)
    this.backupsDir = this.rootDir
    this.chunks = new ChunkStore(this.rootDir)
    this.encryption = encryption
    this.now = settings.now ?? Date.now
    this.generateId = settings.generateId ?? randomUUID
    this.onProgress = settings.onProgress
  }

  /**
   * Creates a new backup: seals and writes every new chunk, then writes the encrypted manifest
   * into `<id>.tmp` and renames that staging directory into place. A failure at any point removes
   * the staging directory and the chunks this call introduced, so `list()` never sees a partial
   * backup and the failed bytes are not counted against any manifest.
   */
  async create(input: BackupCreateInput): Promise<BackupManifest> {
    this.requireUnlocked('create a backup')
    const normalized = normalizeCreateInput(input)
    const id = await this.nextBackupId()
    const createdAtMs = this.now()
    if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs)) {
      throw new BackupError('invalid-argument', 'The backup clock returned an invalid timestamp')
    }
    let createdAt: string
    try {
      createdAt = new Date(createdAtMs).toISOString()
    } catch {
      throw new BackupError('invalid-argument', 'The backup clock returned an invalid timestamp')
    }

    const staging = this.stagingDir(id)
    const createdChunks: string[] = []
    const chunkSizes = new Map<string, number>()
    let stagingPrepared = false
    try {
      await this.prepareStaging(id)
      stagingPrepared = true
      const datasets: BackupDatasetManifest[] = []
      let chunksWritten = 0
      let bytesWritten = 0
      for (let datasetIndex = 0; datasetIndex < normalized.datasets.length; datasetIndex += 1) {
        const dataset = normalized.datasets[datasetIndex]
        const entityIds: string[] = []
        const chunks: string[] = []
        let bytesUncompressed = 0
        for (const entity of dataset.entities) {
          const { bytes, kind } = payloadBytes(entity.payload)
          try {
            const hash = hashChunk(bytes)
            bytesUncompressed += bytes.length
            let size = chunkSizes.get(hash)
            if (size === undefined) {
              const aad = chunkAad({
                backupId: id,
                datasetId: dataset.id,
                entityId: entity.entityId,
                hash
              })
              const envelope = this.sealChunk(bytes, aad, hash)
              const fileBytes = encodeChunkFile({ aad, data: envelope, kind })
              const written = await this.chunks.write(hash, fileBytes)
              size = written.bytes
              chunkSizes.set(hash, size)
              if (written.created) createdChunks.push(hash)
              chunksWritten += 1
              bytesWritten += size
              this.emitProgress({
                phase: 'chunk',
                chunksWritten,
                bytesWritten,
                datasetsWritten: datasetIndex
              })
            }
            entityIds.push(entity.entityId)
            chunks.push(hash)
          } finally {
            bytes.fill(0)
          }
        }
        const uniqueChunks = new Set(chunks)
        let bytesStored = 0
        for (const hash of uniqueChunks) bytesStored += chunkSizes.get(hash) ?? 0
        datasets.push({
          id: dataset.id,
          entities: entityIds.length,
          entityIds,
          bytesUncompressed,
          bytesStored,
          chunks
        })
      }
      const allChunks = new Set<string>()
      let totalUncompressedBytes = 0
      for (const dataset of datasets) {
        totalUncompressedBytes += dataset.bytesUncompressed
        for (const hash of dataset.chunks) allChunks.add(hash)
      }
      let totalStoredBytes = 0
      for (const hash of allChunks) totalStoredBytes += chunkSizes.get(hash) ?? 0
      const manifest: BackupManifest = {
        format: BACKUP_FORMAT,
        version: BACKUP_FORMAT_VERSION,
        id,
        createdAt,
        cursor: normalized.cursor,
        datasets,
        totalStoredBytes,
        totalUncompressedBytes
      }
      // Round-trip through the reader before writing: a bug in the size accounting or manifest
      // shape must fail here, not on the next `list()` after the backup has been committed.
      parseManifest(serializeManifest(manifest))
      const sealedManifest = this.sealManifest(serializeManifest(manifest), id)
      await writeFileAtomic(this.manifestPath(staging), sealedManifest)
      this.emitProgress({
        phase: 'manifest',
        chunksWritten,
        bytesWritten,
        datasetsWritten: datasets.length
      })
      await fsyncDirectoryBestEffort(staging)
      this.emitProgress({
        phase: 'commit',
        chunksWritten,
        bytesWritten,
        datasetsWritten: datasets.length
      })
      const finalDir = this.backupDir(id)
      if ((await this.statOrNull(finalDir)) !== null) {
        throw new BackupError('backup-exists', `A backup with id "${id}" already exists`)
      }
      await rename(staging, finalDir)
      stagingPrepared = false
      await fsyncDirectoryBestEffort(this.backupsDir)
      return manifest
    } catch (error) {
      if (stagingPrepared) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      }
      for (const hash of createdChunks) await this.chunks.remove(hash)
      if (isBackupError(error)) throw error
      throw new BackupError('io-error', `Failed to create the backup: ${describeError(error)}`)
    }
  }

  /**
   * Lists the catalog, newest first. A backup whose manifest cannot be read is reported as an
   * invalid entry instead of throwing for the whole list; invalid entries are appended after the
   * valid ones (they have no trustworthy `createdAt` to sort by).
   */
  async list(): Promise<BackupListEntry[]> {
    this.requireUnlocked('list backups')
    const dirents = await this.readBackupsDirectory()
    const valid: ValidBackupListEntry[] = []
    const invalid: InvalidBackupListEntry[] = []
    for (const dirent of dirents) {
      // The shared chunk tree is store infrastructure, never a backup entry.
      if (dirent.name === CHUNKS_DIR_NAME) continue
      if (!dirent.isDirectory()) {
        if (dirent.name.endsWith(STAGING_SUFFIX)) continue
        invalid.push({
          id: dirent.name,
          valid: false,
          error: { code: 'backup-invalid', message: 'Backup store entry is not a directory' }
        })
        continue
      }
      // Staging directories are uncommitted backups and are never part of the catalog.
      if (dirent.name.endsWith(STAGING_SUFFIX)) continue
      try {
        const manifest = await this.readManifest(dirent.name)
        const pinned = await this.isPinned(dirent.name)
        valid.push({ id: manifest.id, valid: true, pinned, manifest })
      } catch (error) {
        if (isBackupError(error) && error.code === 'vault-locked') throw error
        invalid.push({ id: dirent.name, valid: false, error: toBackupErrorInfo(error) })
      }
    }
    valid.sort((left, right) => {
      const delta = Date.parse(right.manifest.createdAt) - Date.parse(left.manifest.createdAt)
      if (delta !== 0) return delta
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    })
    invalid.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    return [...valid, ...invalid]
  }

  /**
   * Measures the whole store by walking it: the unique chunk files on disk plus the encrypted
   * manifest file of every backup directory (valid or not).
   *
   * This is deliberately different from summing `manifest.totalStoredBytes`: chunks are shared, so
   * that sum counts the same file once per backup. Here every chunk file is counted once and every
   * manifest byte once, which is the number the storage UI must show.
   */
  async getStoreUsage(): Promise<BackupStoreUsage> {
    this.requireUnlocked('measure the backup store usage')
    const entries = await this.list()
    const chunkFiles = await this.chunks.list()
    let chunkBytes = 0
    for (const chunk of chunkFiles) chunkBytes += chunk.bytes
    const manifestBytes = await this.measureManifestBytes()
    const backupCount = entries.filter((entry) => entry.valid).length
    return {
      totalBytes: chunkBytes + manifestBytes,
      chunkBytes,
      manifestBytes,
      chunkCount: chunkFiles.length,
      backupCount,
      invalidCount: entries.length - backupCount
    }
  }

  /**
   * Returns the bytes a `delete()` followed by `garbageCollect()` would actually free for one
   * backup: the backup directory's own files (its manifest and pin marker) plus the chunk files only
   * this backup references.
   *
   * Chunks shared with another live backup are not counted, exactly like GC would keep them. The
   * figure is only meaningful while every other backup is readable: `garbageCollect()` defers when
   * the catalog contains an unreadable backup, so in that case the real reclaimable amount is the
   * directory size alone (the unreadable backup may still reference any chunk).
   */
  async backupBytes(id: string): Promise<number> {
    this.requireUnlocked('measure the storage of a backup')
    if (!isSafeBackupId(id)) {
      throw new BackupError('unsafe-path', 'Invalid backup id: expected a single safe path segment')
    }
    const manifest = await this.readManifest(id)
    const referencedByOthers = new Set<string>()
    for (const entry of await this.list()) {
      if (!entry.valid || entry.id === manifest.id) continue
      for (const dataset of entry.manifest.datasets) {
        for (const hash of dataset.chunks) referencedByOthers.add(hash)
      }
    }
    const ownChunks = new Set<string>()
    for (const dataset of manifest.datasets) {
      for (const hash of dataset.chunks) ownChunks.add(hash)
    }
    let exclusiveChunkBytes = 0
    for (const hash of ownChunks) {
      if (referencedByOthers.has(hash)) continue
      exclusiveChunkBytes += await this.chunks.size(hash)
    }
    return exclusiveChunkBytes + (await this.directoryBytes(this.backupDir(id)))
  }

  /**
   * Returns the manifest plus the exact storage accounting for one backup. Sizes are recomputed
   * from the chunk files on disk and cross-checked against the manifest, so a truncated or
   * mismatched store surfaces as `manifest-mismatch` instead of a believable wrong number.
   */
  async inspect(id: string): Promise<BackupInspection> {
    this.requireUnlocked('inspect backups')
    const manifest = await this.readManifest(id)
    const sizes = await this.measureChunks(manifest)
    let storedBytes = 0
    for (const size of sizes.values()) storedBytes += size
    if (storedBytes !== manifest.totalStoredBytes) {
      throw new BackupError(
        'manifest-mismatch',
        `Backup ${id} records ${manifest.totalStoredBytes} stored bytes but its chunks occupy ${storedBytes}`
      )
    }
    const perDataset: DatasetInspection[] = []
    for (const dataset of manifest.datasets) {
      const uniqueChunks = new Set(dataset.chunks)
      let datasetStored = 0
      for (const hash of uniqueChunks) datasetStored += sizes.get(hash) ?? 0
      if (datasetStored !== dataset.bytesStored) {
        throw new BackupError(
          'manifest-mismatch',
          `Backup ${id} dataset "${dataset.id}" records ${dataset.bytesStored} stored bytes but its chunks occupy ${datasetStored}`
        )
      }
      perDataset.push({
        id: dataset.id,
        entities: dataset.entities,
        chunks: uniqueChunks.size,
        bytesUncompressed: dataset.bytesUncompressed,
        bytesStored: datasetStored
      })
    }
    return {
      manifest,
      chunkCount: sizes.size,
      storedBytes,
      perDataset
    }
  }

  /**
   * Reconstructs every dataset/entity payload in the recorded order. Every chunk is read, its
   * AEAD opened, its plaintext sha256 checked against the content address and its plaintext length
   * checked against the manifest before anything is returned: one bad chunk fails the whole
   * restore with an explicit `BackupError` code, nothing is partially returned.
   */
  async restore(id: string): Promise<RestoredDataset[]> {
    this.requireUnlocked('restore a backup')
    const manifest = await this.readManifest(id)
    const restored: RestoredDataset[] = []
    for (const dataset of manifest.datasets) {
      const entities: RestoredEntity[] = []
      let bytesUncompressed = 0
      for (let index = 0; index < dataset.entities; index += 1) {
        const hash = dataset.chunks[index]
        const entityId = dataset.entityIds[index]
        if (!isChunkHash(hash) || !isSafeEntityId(entityId)) {
          throw new BackupError('backup-invalid', `Backup ${id} has an invalid chunk reference`)
        }
        const opened = await this.openChunk(hash)
        bytesUncompressed += opened.plaintext.length
        entities.push({ entityId, payload: decodePayload(opened.plaintext, opened.kind) })
      }
      if (bytesUncompressed !== dataset.bytesUncompressed) {
        throw new BackupError(
          'manifest-mismatch',
          `Backup ${id} dataset "${dataset.id}" manifest records ${dataset.bytesUncompressed} uncompressed bytes but restored ${bytesUncompressed}`
        )
      }
      restored.push({ id: dataset.id, entities })
    }
    return restored
  }

  /**
   * Re-reads and authenticates every chunk of one backup, plus its storage accounting. Returns the
   * verified accounting on success and throws an explicit `BackupError` on the first defect.
   */
  async verify(id: string): Promise<BackupVerification> {
    this.requireUnlocked('verify a backup')
    const inspection = await this.inspect(id)
    for (const dataset of inspection.manifest.datasets) {
      let bytesUncompressed = 0
      for (const hash of dataset.chunks) {
        const opened = await this.openChunk(hash)
        bytesUncompressed += opened.plaintext.length
      }
      // `bytesUncompressed` includes duplicate payloads, so compare it against the manifest after
      // visiting every chunk of the dataset (the loop above visits duplicates as well).
      if (bytesUncompressed !== dataset.bytesUncompressed) {
        throw new BackupError(
          'manifest-mismatch',
          `Backup ${id} dataset "${dataset.id}" manifest records ${dataset.bytesUncompressed} uncompressed bytes but its chunks restore ${bytesUncompressed}`
        )
      }
    }
    return {
      id: inspection.manifest.id,
      chunkCount: inspection.chunkCount,
      storedBytes: inspection.storedBytes,
      totalUncompressedBytes: inspection.manifest.totalUncompressedBytes,
      datasets: inspection.perDataset
    }
  }

  /**
   * Deletes one backup directory. Chunks are intentionally left in place: other backups may share
   * them, so reclaiming bytes is `garbageCollect()`'s job. Refuses to delete a pinned backup unless
   * the caller explicitly confirms with `keepPinned: false`.
   */
  async delete(id: string, options: DeleteBackupOptions = {}): Promise<void> {
    if (!isSafeBackupId(id)) {
      throw new BackupError('unsafe-path', 'Invalid backup id: expected a single safe path segment')
    }
    const keepPinned = options.keepPinned ?? true
    const info = await this.statOrNull(this.backupDir(id))
    if (info === null) throw new BackupError('backup-not-found', `No backup exists with id "${id}"`)
    if (!info.isDirectory()) {
      throw new BackupError('backup-invalid', `The backup entry "${id}" is not a directory`)
    }
    if (keepPinned && (await this.isPinned(id))) {
      throw new BackupError(
        'pinned',
        `Backup "${id}" is pinned; unpin it or delete it with keepPinned: false`
      )
    }
    try {
      await rm(this.backupDir(id), { recursive: true, force: true })
      await fsyncDirectoryBestEffort(this.backupsDir)
    } catch (error) {
      throw new BackupError('io-error', `Failed to delete backup "${id}": ${describeError(error)}`)
    }
  }

  /** Pins or unpins a backup. Pinned backups survive `applyRetention()` and `delete()` by default. */
  async pin(id: string, pinned: boolean): Promise<void> {
    if (!isSafeBackupId(id)) {
      throw new BackupError('unsafe-path', 'Invalid backup id: expected a single safe path segment')
    }
    const info = await this.statOrNull(this.backupDir(id))
    if (info === null) throw new BackupError('backup-not-found', `No backup exists with id "${id}"`)
    if (!info.isDirectory()) {
      throw new BackupError('backup-invalid', `The backup entry "${id}" is not a directory`)
    }
    try {
      if (pinned) {
        await writeFileAtomic(this.pinPath(id), 'pinned\n')
      } else {
        await rm(this.pinPath(id), { force: true })
      }
    } catch (error) {
      throw new BackupError(
        'io-error',
        `Failed to ${pinned ? 'pin' : 'unpin'} backup "${id}": ${describeError(error)}`
      )
    }
  }

  /** Whether a backup carries the pin marker. Does not need the vault (it is a cleartext marker). */
  async isPinned(id: string): Promise<boolean> {
    if (!isSafeBackupId(id)) {
      throw new BackupError('unsafe-path', 'Invalid backup id: expected a single safe path segment')
    }
    return (await this.statOrNull(this.pinPath(id))) !== null
  }

  /**
   * Applies the retention policy: keep the newest `keepLast` unpinned backups plus one backup per
   * ISO week for `keepWeeklyDays` days; pinned backups are always kept and corrupt catalog entries
   * are never auto-deleted. Returns the deleted and kept ids (newest-first).
   */
  async applyRetention(options: RetentionOptions = {}): Promise<RetentionResult> {
    this.requireUnlocked('apply the backup retention policy')
    const keepLast = readNonNegativeOption(options.keepLast, DEFAULT_KEEP_LAST, 'keepLast')
    const keepWeeklyDays = readNonNegativeOption(
      options.keepWeeklyDays,
      DEFAULT_KEEP_WEEKLY_DAYS,
      'keepWeeklyDays'
    )
    const entries = await this.list()
    const valid = entries.filter((entry): entry is ValidBackupListEntry => entry.valid)
    const now = this.now()
    const weeklyWindowMs = keepWeeklyDays * DAY_MS
    const kept = new Set<string>()
    const usedWeeks = new Set<string>()
    // Pinned backups are retained unconditionally; when inside the weekly window they also count as
    // that week's representative.
    for (const entry of valid) {
      if (!entry.pinned) continue
      kept.add(entry.id)
      if (now - Date.parse(entry.manifest.createdAt) <= weeklyWindowMs) {
        usedWeeks.add(isoWeekKey(Date.parse(entry.manifest.createdAt)))
      }
    }
    let lastKept = 0
    for (const entry of valid) {
      if (entry.pinned) continue
      const createdAtMs = Date.parse(entry.manifest.createdAt)
      const withinWindow = now - createdAtMs <= weeklyWindowMs
      const week = isoWeekKey(createdAtMs)
      if (lastKept < keepLast) {
        kept.add(entry.id)
        lastKept += 1
        if (withinWindow) usedWeeks.add(week)
        continue
      }
      if (withinWindow && !usedWeeks.has(week)) {
        kept.add(entry.id)
        usedWeeks.add(week)
      }
    }
    const deleted: string[] = []
    for (const entry of valid) {
      if (kept.has(entry.id)) continue
      // Non-pinned by construction: pinned ids are always in `kept`.
      await this.delete(entry.id)
      deleted.push(entry.id)
    }
    const keptIds = valid.filter((entry) => kept.has(entry.id)).map((entry) => entry.id)
    return { deleted, kept: keptIds }
  }

  /**
   * Removes chunk files no valid manifest references and returns the number of bytes freed. This is
   * the only operation that reclaims chunk storage: deleting a backup leaves shared chunks alone.
   * When the catalog contains an unreadable backup the collection is skipped (returns 0), because
   * this store cannot know which chunks that backup still needs; the caller can delete the broken
   * backup explicitly first.
   */
  async garbageCollect(): Promise<number> {
    this.requireUnlocked('remove unreferenced backup chunks')
    const entries = await this.list()
    if (entries.some((entry) => !entry.valid)) return 0
    const referenced = new Set<string>()
    for (const entry of entries) {
      if (!entry.valid) continue
      for (const dataset of entry.manifest.datasets) {
        for (const hash of dataset.chunks) referenced.add(hash)
      }
    }
    const collected = await this.chunks.collectGarbage(referenced)
    await this.removeStaleStagingDirectories()
    return collected.freedBytes
  }

  private async nextBackupId(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = this.generateId()
      if (!isSafeBackupId(candidate)) {
        throw new BackupError(
          'invalid-argument',
          'The backup id generator returned an unsafe path segment'
        )
      }
      if ((await this.statOrNull(this.backupDir(candidate))) !== null) continue
      if ((await this.statOrNull(this.stagingDir(candidate))) !== null) continue
      return candidate
    }
    throw new BackupError('backup-exists', 'Could not generate a unique backup id')
  }

  private requireUnlocked(operation: string): void {
    if (!this.encryption.isUnlocked()) {
      throw new BackupError(
        'vault-locked',
        `The vault is locked; unlock it before trying to ${operation}`
      )
    }
  }

  private emitProgress(progress: BackupProgress): void {
    if (!this.onProgress) return
    this.onProgress(progress)
  }

  private sealChunk(plaintext: Uint8Array, aad: string, hash: string): string {
    try {
      return this.encryption.seal(plaintext, aad)
    } catch (error) {
      if (isBackupError(error)) throw error
      if (!this.encryption.isUnlocked()) {
        throw new BackupError('vault-locked', 'The vault is locked; unlock it to create a backup')
      }
      throw new BackupError(
        'io-error',
        `Failed to encrypt backup chunk ${hash}: ${describeError(error)}`
      )
    }
  }

  private sealManifest(plaintext: string, backupId: string): string {
    try {
      return this.encryption.seal(Buffer.from(plaintext, 'utf8'), manifestAad(backupId))
    } catch (error) {
      if (isBackupError(error)) throw error
      if (!this.encryption.isUnlocked()) {
        throw new BackupError('vault-locked', 'The vault is locked; unlock it to create a backup')
      }
      throw new BackupError(
        'io-error',
        `Failed to encrypt the backup manifest: ${describeError(error)}`
      )
    }
  }

  private async readManifest(id: string): Promise<BackupManifest> {
    if (!isSafeBackupId(id)) {
      throw new BackupError('unsafe-path', 'Invalid backup id: expected a single safe path segment')
    }
    const directory = this.backupDir(id)
    const info = await this.statOrNull(directory)
    if (info === null) {
      throw new BackupError('backup-not-found', `No backup exists with id "${id}"`)
    }
    if (!info.isDirectory()) {
      throw new BackupError('backup-invalid', `The backup entry "${id}" is not a directory`)
    }
    let raw: Buffer
    try {
      raw = await readFile(this.manifestPath(directory))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new BackupError('backup-invalid', `Backup "${id}" has no readable manifest`)
      }
      throw new BackupError(
        'io-error',
        `Failed to read the manifest of backup "${id}": ${describeError(error)}`
      )
    }
    if (raw.length === 0 || raw.length > MAX_MANIFEST_BYTES) {
      throw new BackupError('backup-invalid', `Backup "${id}" has an invalid manifest size`)
    }
    let plaintext: Buffer
    try {
      plaintext = Buffer.from(this.encryption.open(raw.toString('utf8'), manifestAad(id)))
    } catch (error) {
      if (isBackupError(error) && error.code === 'vault-locked') throw error
      throw new BackupError(
        'backup-invalid',
        `Backup "${id}" manifest cannot be decrypted: ${describeError(error)}`
      )
    }
    const manifest = parseManifest(plaintext.toString('utf8'))
    if (manifest.id !== id) {
      throw new BackupError(
        'backup-invalid',
        `Backup manifest id "${manifest.id}" does not match its directory "${id}"`
      )
    }
    return manifest
  }

  /** Stats every unique chunk once; a missing chunk is a hard error (the backup is incomplete). */
  private async measureChunks(manifest: BackupManifest): Promise<Map<string, number>> {
    const sizes = new Map<string, number>()
    for (const dataset of manifest.datasets) {
      for (const hash of dataset.chunks) {
        if (sizes.has(hash)) continue
        sizes.set(hash, await this.chunks.size(hash))
      }
    }
    return sizes
  }

  /** Reads, authenticates, hash-verifies and returns one chunk's plaintext. */
  private async openChunk(hash: string): Promise<{ plaintext: Buffer; kind: ChunkPayloadKind }> {
    const fileBytes = await this.chunks.read(hash)
    const record = parseChunkFile(fileBytes)
    validateChunkAad(record.aad, hash)
    let plaintext: Buffer
    try {
      plaintext = Buffer.from(this.encryption.open(record.data, record.aad))
    } catch (error) {
      if (isBackupError(error) && error.code === 'vault-locked') throw error
      throw new BackupError(
        'chunk-auth-failed',
        `Backup chunk ${hash} failed authentication: ${describeError(error)}`
      )
    }
    const actual = hashChunk(plaintext)
    if (actual !== hash) {
      throw new BackupError(
        'chunk-hash-mismatch',
        `Backup chunk ${hash} decrypted to bytes with sha256 ${actual}; the chunk store is corrupt`
      )
    }
    return { plaintext, kind: record.kind }
  }

  private async prepareStaging(id: string): Promise<void> {
    try {
      await mkdir(this.backupsDir, { recursive: true, mode: 0o700 })
    } catch (error) {
      throw new BackupError(
        'io-error',
        `Failed to create the backup store directory: ${describeError(error)}`
      )
    }
    const staging = this.stagingDir(id)
    // A stale staging directory can only be an artifact of an earlier crash of this store.
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    try {
      await mkdir(staging, { recursive: false, mode: 0o700 })
    } catch (error) {
      throw new BackupError(
        'io-error',
        `Failed to create the backup staging directory: ${describeError(error)}`
      )
    }
  }

  private async readBackupsDirectory(): Promise<Array<{ name: string; isDirectory(): boolean }>> {
    try {
      return await readdir(this.backupsDir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new BackupError('io-error', `Failed to read the backup store: ${describeError(error)}`)
    }
  }

  private async removeStaleStagingDirectories(): Promise<void> {
    const dirents = await this.readBackupsDirectory()
    for (const dirent of dirents) {
      if (!dirent.name.endsWith(STAGING_SUFFIX)) continue
      await rm(join(this.backupsDir, dirent.name), { recursive: true, force: true }).catch(
        () => undefined
      )
    }
  }

  /**
   * On-disk size of every manifest file under a backup directory. Unreadable manifests still count:
   * they occupy disk even though `list()` reports them as invalid.
   */
  private async measureManifestBytes(): Promise<number> {
    let total = 0
    for (const dirent of await this.readBackupsDirectory()) {
      if (dirent.name === CHUNKS_DIR_NAME || dirent.name.endsWith(STAGING_SUFFIX)) continue
      if (!dirent.isDirectory()) continue
      const info = await this.statOrNull(this.manifestPath(join(this.backupsDir, dirent.name)))
      if (info !== null && info.isFile()) total += info.size
    }
    return total
  }

  /** Total size of the regular files below `directory` (the per-backup manifest and pin marker). */
  private async directoryBytes(directory: string): Promise<number> {
    let total = 0
    let dirents
    try {
      dirents = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw new BackupError(
        'io-error',
        `Failed to measure the backup directory ${directory}: ${describeError(error)}`
      )
    }
    for (const dirent of dirents) {
      const path = join(directory, dirent.name)
      if (dirent.isDirectory()) {
        total += await this.directoryBytes(path)
        continue
      }
      if (!dirent.isFile()) continue
      const info = await this.statOrNull(path)
      if (info !== null) total += info.size
    }
    return total
  }

  private async statOrNull(path: string): Promise<Stats | null> {
    try {
      return await stat(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new BackupError('io-error', `Failed to inspect ${path}: ${describeError(error)}`)
    }
  }

  private backupDir(id: string): string {
    return join(this.backupsDir, id)
  }

  private stagingDir(id: string): string {
    return join(this.backupsDir, `${id}${STAGING_SUFFIX}`)
  }

  private manifestPath(backupDir: string): string {
    return join(backupDir, MANIFEST_FILE_NAME)
  }

  private pinPath(id: string): string {
    return join(this.backupDir(id), PIN_MARKER_FILE_NAME)
  }
}

function decodePayload(plaintext: Buffer, kind: ChunkPayloadKind): BackupPayload {
  if (kind === 'utf8') return plaintext.toString('utf8')
  return new Uint8Array(plaintext)
}

/**
 * Builds the file-backed backup store for `rootDir` (the backups directory, for example
 * `<userData>/backups`). This is the integration point for the sync/vault layer:
 *
 * ```ts
 * const encryption = createVaultEncryption(vaultService)
 * const backups = createFileBackupStore(join(userDataDir, 'backups'), { encryption })
 * ```
 *
 * The manager reads the vault state on every operation, so the store can be created before the
 * vault is unlocked; `create`/`restore` fail with `vault-locked` until it is.
 */
export function createFileBackupStore(
  rootDir: string,
  options: FileBackupStoreOptions
): BackupManager {
  if (!options || typeof options !== 'object') {
    throw new BackupError(
      'invalid-argument',
      'createFileBackupStore requires options with an EncryptionPort'
    )
  }
  return new BackupManager({
    rootDir,
    encryption: options.encryption,
    now: options.now,
    generateId: options.generateId,
    onProgress: options.onProgress
  })
}
