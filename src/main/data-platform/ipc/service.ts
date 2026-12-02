/**
 * `DataPlatformService` — the edition-independent main-process facade behind the
 * `data-platform:*` IPC channels (RFC §§7–10).
 *
 * It is the composition point of three already-tested building blocks and deliberately contains no
 * policy of its own:
 *
 * - **vault** (`VaultService`) — key material at rest; constructed lazily so `status()` answers
 *   `uninitialized` before any vault exists and the backup store can be built before unlock;
 * - **backups** (`BackupManager`) — encrypted, content-addressed snapshots; the manager is injected
 *   with `createVaultEncryption(vaultService)` and reads the live lock state on every operation;
 * - **sync** — a read-only status snapshot and the per-dataset scope switches, both behind small
 *   ports so this module stays Electron-free and unit-testable in plain Node.
 *
 * ## Injected ports
 *
 * The concrete profile paths, the settings-backed scope store, the entity exporter and the sync
 * status reader are **not** built here; the IPC registration (`src/main/ipc/data-platform.ts`) is
 * the composition root that supplies them. That keeps the service free of Electron/`settings.json`
 * imports and lets the tests inject a temporary directory, a fake settings store and a fake
 * exporter.
 *
 * ## Failure model
 *
 * Every method resolves to a `DataPlatformResult` union and never rejects: a locked vault yields
 * `{ ok: false, code: 'vault-locked' }` instead of an exception crossing the IPC boundary. The raw
 * vault/backup error codes are mapped to the stable codes in `shared/data-platform/api.ts`.
 */
import {
  DATASETS,
  defaultSyncScope,
  isDatasetId,
  type DatasetId
} from '../../../shared/data-platform/datasets.ts'
import type {
  BackupListEntryDto,
  BackupManifestSummary,
  BackupRestoreResultDto,
  DataPlatformErrorCode,
  DataPlatformFailure,
  DataPlatformResult,
  SyncScope,
  SyncStatusDto,
  VaultStatusDto
} from '../../../shared/data-platform/api.ts'
import {
  createFileBackupStore,
  createVaultEncryption,
  isBackupError,
  type BackupErrorCode,
  type BackupManager,
  type BackupManifest,
  type BackupPayload
} from '../backup/index.ts'
import {
  VaultService,
  isVaultError,
  type UnlockFactor,
  type VaultErrorCode,
  type VaultStatus
} from '../vault/index.ts'

/**
 * `data_sync_state.id` of the local profile.
 *
 * The sync-state table is keyed by id so it can later hold one row per account data space; the
 * IPC status reader and the (pending) sync-engine wiring must therefore agree on this value.
 */
export const DATA_PLATFORM_SYNC_STATE_ID = 'default'

/**
 * Attempt cap after which the status reports a change as stalled.
 *
 * `getSyncStatus()` needs the same cap the sync engine uses to decide "no longer retried"; it
 * mirrors `SyncEngine`'s `maxConflictAttempts` default of 5.
 */
export const DATA_PLATFORM_MAX_CONFLICT_ATTEMPTS = 5

// ---------------------------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------------------------

/** One entity as exported for a backup: its stable id plus the canonical (possibly binary) payload. */
export interface BackupEntityPayload {
  readonly entityId: string
  readonly payload: BackupPayload
}

/** One dataset as exported for a backup. */
export interface BackupDatasetPayload {
  readonly id: DatasetId
  readonly entities: readonly BackupEntityPayload[]
}

/** A point-in-time export of the datasets selected for a backup. */
export interface BackupSnapshot {
  /** Sync cursor the snapshot was taken at; 0 while the sync engine is not wired. */
  readonly cursor: number
  readonly datasets: readonly BackupDatasetPayload[]
}

/**
 * Port that produces the dataset payloads a backup should contain.
 *
 * The real implementation reads the domain tables (the "exporter" wiring task); until it lands,
 * `nullExporter` returns a valid empty snapshot so `createBackup()` still exercises the whole
 * encrypted store path instead of failing.
 */
export interface DatasetExporter {
  exportDatasets(datasets: readonly DatasetId[]): Promise<BackupSnapshot>
}

/** Production placeholder until the entity exporter is wired: an empty snapshot at cursor 0. */
export const nullExporter: DatasetExporter = Object.freeze({
  async exportDatasets(): Promise<BackupSnapshot> {
    return { cursor: 0, datasets: [] }
  }
})

/**
 * The settings-backed per-dataset scope switches (`settings.json` → `dataPlatform.sync.scope`).
 *
 * `readScope()` returns the stored value **untrusted**: the service normalises it against the
 * registry defaults, so a corrupted or partially written settings file degrades to defaults instead
 * of breaking the Data Platform page.
 */
export interface SyncScopeStore {
  readScope(): unknown
  writeScope(scope: SyncScope): void
}

/** Read-only sync snapshot provider; the production wiring delegates to `getSyncStatus()`. */
export interface SyncStatusReader {
  read(): Promise<SyncStatusDto>
}

// ---------------------------------------------------------------------------------------------
// Pure scope helpers (shared with the production wiring and covered directly by the tests)
// ---------------------------------------------------------------------------------------------

/** True for a plain JSON object (not an array, not `null`). */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Resolves a persisted scope record to a full registry-shaped scope.
 *
 * Missing, non-boolean or unknown entries fall back to `defaultSyncScope()`. This is the tolerant
 * read path: it never fails, so the UI always gets a usable switch set.
 */
export function normalizeSyncScope(persisted: unknown): SyncScope {
  const defaults = defaultSyncScope()
  const scope = {} as Record<DatasetId, boolean>
  const record = isPlainRecord(persisted) ? persisted : {}
  for (const dataset of DATASETS) {
    const value = record[dataset.id]
    scope[dataset.id] = typeof value === 'boolean' ? value : defaults[dataset.id]
  }
  return scope
}

/**
 * Parses a scope supplied by the renderer for persistence.
 *
 * Unlike `normalizeSyncScope`, this is the strict write path: every registry dataset must carry an
 * explicit boolean. Rejecting a partial record is deliberate — silently defaulting missing entries
 * would flip datasets the user had switched off. Unknown keys are ignored so a newer renderer does
 * not break an older main process.
 */
export function parseSyncScope(
  value: unknown
): { ok: true; scope: SyncScope } | { ok: false; message: string } {
  if (!isPlainRecord(value)) {
    return { ok: false, message: 'scope must be an object mapping dataset ids to booleans' }
  }
  const scope = {} as Record<DatasetId, boolean>
  for (const dataset of DATASETS) {
    const entry = value[dataset.id]
    if (typeof entry !== 'boolean') {
      return { ok: false, message: `scope["${dataset.id}"] must be a boolean` }
    }
    scope[dataset.id] = entry
  }
  return { ok: true, scope }
}

// ---------------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------------

export interface DataPlatformServiceOptions {
  /** Directory that stores `vault.json` (production: `<userData>/vault`). */
  readonly vaultDir: string
  /** Backup store root (production: `<userData>/backups`). */
  readonly backupsDir: string
  /** Persisted scope switches (production: the app `settings.json` store). */
  readonly scopeStore: SyncScopeStore
  /** Entity export port for backups; defaults to `nullExporter` until the wiring task lands. */
  readonly exporter?: DatasetExporter
  /** Read-only sync snapshot; defaults to an empty snapshot until the sync engine is wired. */
  readonly syncStatusReader?: SyncStatusReader
  /** Injectable clock for deterministic tests. */
  readonly now?: () => number
  /** Injectable backup id generator for deterministic tests. */
  readonly generateId?: () => string
}

/** Empty sync snapshot: the shape the Data Platform page sees before the sync engine is wired. */
const EMPTY_SYNC_STATUS: SyncStatusDto = Object.freeze({
  cursor: 0,
  deviceSeq: 0,
  pending: 0,
  inflight: 0,
  acked: 0,
  stalled: 0,
  datasets: Object.freeze([])
})

function success<T>(data: T): DataPlatformResult<T> {
  return { ok: true, data }
}

function failure(code: DataPlatformErrorCode, message: string): DataPlatformResult<never> {
  return { ok: false, code, message }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function vaultErrorCode(code: VaultErrorCode): DataPlatformErrorCode {
  switch (code) {
    case 'locked':
      return 'vault-locked'
    case 'not-initialized':
      return 'vault-uninitialized'
    case 'already-initialized':
      return 'vault-already-initialized'
    case 'invalid-factor':
      return 'invalid-factor'
    case 'missing-slot':
      return 'vault-missing-slot'
    case 'invalid-argument':
      return 'invalid-argument'
    case 'unsafe-path':
      return 'unsafe-path'
    case 'invalid-vault':
    case 'unsupported-version':
    case 'invalid-base64':
    case 'invalid-envelope':
    case 'decryption-failed':
    case 'duplicate-path':
    case 'target-not-empty':
    case 'container-corrupt':
    case 'source-changed':
      return 'vault-invalid'
    case 'io-error':
      return 'io-error'
    default:
      return 'internal'
  }
}

function backupErrorCode(code: BackupErrorCode): DataPlatformErrorCode {
  switch (code) {
    case 'vault-locked':
      return 'vault-locked'
    case 'backup-not-found':
      return 'backup-not-found'
    case 'pinned':
      return 'backup-pinned'
    case 'unsafe-path':
      return 'unsafe-path'
    case 'invalid-argument':
      return 'invalid-argument'
    case 'backup-invalid':
    case 'unsupported-version':
    case 'manifest-mismatch':
    case 'backup-exists':
    case 'chunk-missing':
    case 'chunk-corrupt':
    case 'chunk-auth-failed':
    case 'chunk-hash-mismatch':
      return 'backup-invalid'
    case 'io-error':
      return 'io-error'
    default:
      return 'internal'
  }
}

function vaultFailure(error: unknown): DataPlatformResult<never> {
  if (isVaultError(error)) return failure(vaultErrorCode(error.code), error.message)
  return failure('internal', `The vault operation failed: ${errorMessage(error)}`)
}

function backupFailure(error: unknown): DataPlatformResult<never> {
  if (isBackupError(error)) return failure(backupErrorCode(error.code), error.message)
  return failure('internal', `The backup operation failed: ${errorMessage(error)}`)
}

function toVaultStatusDto(status: VaultStatus): VaultStatusDto {
  return {
    state: status.state,
    initialized: status.initialized,
    version: status.version,
    slotKinds: [...status.slotKinds]
  }
}

/**
 * Reduces an encrypted manifest to the wire shape: sizes and counts only.
 *
 * The manifest's parallel `entityIds` / `chunks` arrays stay in the main process — they are large
 * and the UI never renders them.
 */
function toBackupManifestSummary(manifest: BackupManifest): BackupManifestSummary {
  return {
    id: manifest.id,
    createdAt: manifest.createdAt,
    cursor: manifest.cursor,
    datasets: manifest.datasets.map((dataset) => ({
      id: dataset.id,
      entities: dataset.entities,
      chunks: new Set(dataset.chunks).size,
      bytesUncompressed: dataset.bytesUncompressed,
      bytesStored: dataset.bytesStored
    })),
    totalStoredBytes: manifest.totalStoredBytes,
    totalUncompressedBytes: manifest.totalUncompressedBytes
  }
}

function payloadByteLength(payload: BackupPayload): number {
  return typeof payload === 'string' ? Buffer.byteLength(payload, 'utf8') : payload.byteLength
}

/** Options for `createBackup`; the payload list itself is the first argument. */
export interface CreateBackupOptions {
  /** Narrow the backup to these datasets; omitted = the registry's `backupByDefault` selection. */
  readonly datasetIds?: readonly DatasetId[]
}

function isBackupId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

export class DataPlatformService {
  private readonly vaultDir: string
  private readonly backupsDir: string
  private readonly scopeStore: SyncScopeStore
  private readonly exporter: DatasetExporter
  private readonly syncStatusReader: SyncStatusReader
  private readonly now: (() => number) | undefined
  private readonly generateId: (() => string) | undefined
  /** Lazily constructed so `status()` works before a vault has ever been initialized. */
  private vaultService: VaultService | null = null
  /** Lazily constructed together with the vault encryption port. */
  private backupManager: BackupManager | null = null

  constructor(options: DataPlatformServiceOptions) {
    if (!options || typeof options !== 'object') {
      throw new Error('DataPlatformService requires an options object')
    }
    if (typeof options.vaultDir !== 'string' || options.vaultDir.length === 0) {
      throw new Error('DataPlatformService requires a vault directory')
    }
    if (typeof options.backupsDir !== 'string' || options.backupsDir.length === 0) {
      throw new Error('DataPlatformService requires a backup store directory')
    }
    if (
      !options.scopeStore ||
      typeof options.scopeStore.readScope !== 'function' ||
      typeof options.scopeStore.writeScope !== 'function'
    ) {
      throw new Error('DataPlatformService requires a SyncScopeStore')
    }
    this.vaultDir = options.vaultDir
    this.backupsDir = options.backupsDir
    this.scopeStore = options.scopeStore
    this.exporter = options.exporter ?? nullExporter
    this.syncStatusReader =
      options.syncStatusReader ??
      Object.freeze({
        async read(): Promise<SyncStatusDto> {
          return EMPTY_SYNC_STATUS
        }
      })
    this.now = options.now
    this.generateId = options.generateId
  }

  // ── Vault ────────────────────────────────────────────────────────────────────────────────────

  /** Current vault state; safe before initialization and cheap enough for a page refresh. */
  status(): DataPlatformResult<VaultStatusDto> {
    try {
      return success(toVaultStatusDto(this.vault().status))
    } catch (error) {
      return vaultFailure(error)
    }
  }

  /**
   * Creates the vault (and leaves it unlocked). Returns the one-time recovery code, which the
   * renderer must show once and never request again.
   */
  async initializeVault(passphrase: string): Promise<
    DataPlatformResult<{
      recoveryCode: string | null
      status: VaultStatusDto
    }>
  > {
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      return failure('invalid-argument', 'A non-empty passphrase is required')
    }
    try {
      const result = await this.vault().initialize(passphrase)
      return success({
        recoveryCode: result.recoveryCode,
        status: toVaultStatusDto(this.vault().status)
      })
    } catch (error) {
      return vaultFailure(error)
    }
  }

  /** Unlocks the vault with a passphrase, recovery code or WebAuthn PRF output. */
  async unlockVault(factor: UnlockFactor): Promise<DataPlatformResult<VaultStatusDto>> {
    if (!factor || typeof factor !== 'object') {
      return failure('invalid-argument', 'An unlock factor is required')
    }
    try {
      await this.vault().unlock(factor)
      return success(toVaultStatusDto(this.vault().status))
    } catch (error) {
      return vaultFailure(error)
    }
  }

  /** Overwrites the in-memory master key; idempotent. */
  lockVault(): DataPlatformResult<VaultStatusDto> {
    try {
      this.vault().lock()
      return success(toVaultStatusDto(this.vault().status))
    } catch (error) {
      return vaultFailure(error)
    }
  }

  // ── Backups ─────────────────────────────────────────────────────────────────────────────────

  /** Backup catalog, newest first; unreadable backups are reported as invalid entries. */
  async listBackups(): Promise<DataPlatformResult<BackupListEntryDto[]>> {
    const locked = this.lockedFailure('list backups')
    if (locked) return locked
    try {
      const entries = await this.backupStore().list()
      return success(
        entries.map((entry): BackupListEntryDto => {
          if (entry.valid) {
            return {
              valid: true,
              id: entry.id,
              pinned: entry.pinned,
              manifest: toBackupManifestSummary(entry.manifest)
            }
          }
          // `entry.error` is already the serialisable `BackupErrorInfo` produced by the catalog.
          return {
            valid: false,
            id: entry.id,
            error: { code: entry.error.code, message: entry.error.message }
          }
        })
      )
    } catch (error) {
      return backupFailure(error)
    }
  }

  /**
   * Creates a backup of the selected datasets.
   *
   * `datasets` is the explicit payload list used by the caller (tests, and the future exporter
   * wiring). When it is omitted the configured `DatasetExporter` produces the snapshot; the
   * production no-op exporter returns an empty snapshot until that wiring lands. The renderer never
   * supplies payloads.
   */
  async createBackup(
    datasets?: readonly BackupDatasetPayload[],
    options: CreateBackupOptions = {}
  ): Promise<DataPlatformResult<BackupManifestSummary>> {
    if (datasets !== undefined) {
      if (!Array.isArray(datasets)) {
        return failure('invalid-argument', 'datasets must be an array')
      }
      for (const dataset of datasets) {
        if (
          !dataset ||
          typeof dataset !== 'object' ||
          !isDatasetId(dataset.id) ||
          !Array.isArray(dataset.entities)
        ) {
          return failure(
            'invalid-argument',
            'Every backup dataset must have a registry id and an entity list'
          )
        }
      }
    }
    if (options.datasetIds !== undefined) {
      const ids = options.datasetIds
      if (!Array.isArray(ids) || !ids.every((id) => isDatasetId(id))) {
        return failure('invalid-argument', 'datasetIds must be an array of registry dataset ids')
      }
      if (new Set(ids).size !== ids.length) {
        return failure('invalid-argument', 'datasetIds must not contain duplicates')
      }
    }
    const locked = this.lockedFailure('create a backup')
    if (locked) return locked
    try {
      let cursor = 0
      let payloads: readonly BackupDatasetPayload[]
      if (datasets !== undefined) {
        payloads = datasets
      } else {
        const snapshot = await this.exporter.exportDatasets(this.selectedDatasetIds(options))
        payloads = snapshot.datasets
        cursor = snapshot.cursor
      }
      const manifest = await this.backupStore().create({
        cursor,
        datasets: payloads.map((dataset) => ({
          id: dataset.id,
          entities: dataset.entities.map((entity) => ({
            entityId: entity.entityId,
            payload: entity.payload
          }))
        }))
      })
      return success(toBackupManifestSummary(manifest))
    } catch (error) {
      return backupFailure(error)
    }
  }

  /**
   * Verifies and restores one backup.
   *
   * Every chunk hash and AEAD tag is verified before anything is returned, so a corrupt backup
   * fails the whole restore. The restored payloads are **not** sent to the renderer: applying them
   * into the domain tables is the restore/importer wiring task, and this method returns only the
   * verified summary until then.
   */
  async restoreBackup(id: string): Promise<DataPlatformResult<BackupRestoreResultDto>> {
    if (!isBackupId(id)) {
      return failure('invalid-argument', 'A backup id is required')
    }
    const locked = this.lockedFailure('restore a backup')
    if (locked) return locked
    try {
      const restored = await this.backupStore().restore(id)
      let totalEntities = 0
      let totalUncompressedBytes = 0
      const datasets = restored.map((dataset) => {
        let bytesUncompressed = 0
        for (const entity of dataset.entities) {
          bytesUncompressed += payloadByteLength(entity.payload)
        }
        totalEntities += dataset.entities.length
        totalUncompressedBytes += bytesUncompressed
        return {
          id: dataset.id,
          entities: dataset.entities.length,
          bytesUncompressed
        }
      })
      return success({ id, datasets, totalEntities, totalUncompressedBytes })
    } catch (error) {
      return backupFailure(error)
    }
  }

  /**
   * Deletes one backup directory. Pinned backups are refused (`backup-pinned`) unless the user
   * unpins them first; chunks are reclaimed by `garbageCollect()`, not by this call.
   */
  async deleteBackup(id: string): Promise<DataPlatformResult<{ id: string }>> {
    if (!isBackupId(id)) {
      return failure('invalid-argument', 'A backup id is required')
    }
    const locked = this.lockedFailure('delete a backup')
    if (locked) return locked
    try {
      await this.backupStore().delete(id)
      return success({ id })
    } catch (error) {
      return backupFailure(error)
    }
  }

  /** Pins or unpins a backup; pinned backups survive the retention policy. */
  async pinBackup(
    id: string,
    pinned: boolean
  ): Promise<DataPlatformResult<{ id: string; pinned: boolean }>> {
    if (!isBackupId(id)) {
      return failure('invalid-argument', 'A backup id is required')
    }
    if (typeof pinned !== 'boolean') {
      return failure('invalid-argument', 'pinned must be a boolean')
    }
    const locked = this.lockedFailure('pin a backup')
    if (locked) return locked
    try {
      await this.backupStore().pin(id, pinned)
      return success({ id, pinned })
    } catch (error) {
      return backupFailure(error)
    }
  }

  // ── Sync ────────────────────────────────────────────────────────────────────────────────────

  /** Read-only sync snapshot; an empty snapshot until the sync engine is wired. */
  async syncStatus(): Promise<DataPlatformResult<SyncStatusDto>> {
    try {
      return success(await this.syncStatusReader.read())
    } catch (error) {
      return failure('internal', `Failed to read the sync status: ${errorMessage(error)}`)
    }
  }

  /** Resolved per-dataset sync switches; corrupted persisted values fall back to the defaults. */
  getScope(): DataPlatformResult<SyncScope> {
    try {
      return success(normalizeSyncScope(this.scopeStore.readScope()))
    } catch (error) {
      return failure('io-error', `Failed to read the sync scope: ${errorMessage(error)}`)
    }
  }

  /**
   * Persists a complete scope record. A partial record is rejected instead of merged: merging would
   * silently flip datasets the user had switched off.
   *
   * The sync engine is not wired yet, so this method only persists; the wiring task must call
   * `resetSync()` / re-snapshot when a dataset is enabled.
   */
  async setScope(scope: unknown): Promise<DataPlatformResult<SyncScope>> {
    const parsed = parseSyncScope(scope)
    if (!parsed.ok) return failure('invalid-argument', parsed.message)
    try {
      this.scopeStore.writeScope(parsed.scope)
      return success(parsed.scope)
    } catch (error) {
      return failure('io-error', `Failed to persist the sync scope: ${errorMessage(error)}`)
    }
  }

  // ── Internals ───────────────────────────────────────────────────────────────────────────────

  /**
   * Vault gate for the backup surface.
   *
   * `create`/`restore`/`list` need the key in the core and would already raise `vault-locked`;
   * delete and pin are metadata-only operations there (removing a directory / writing a cleartext
   * pin marker). The IPC surface deliberately treats the vault as one hard gate for the whole Data
   * Platform page, so every backup channel behaves identically while locked.
   */
  private lockedFailure(operation: string): DataPlatformFailure | null {
    if (this.vault().status.state === 'unlocked') return null
    return {
      ok: false,
      code: 'vault-locked',
      message: `The vault is locked; unlock it before trying to ${operation}`
    }
  }

  private vault(): VaultService {
    this.vaultService ??= new VaultService({ vaultDir: this.vaultDir, now: this.now })
    return this.vaultService
  }

  private backupStore(): BackupManager {
    if (this.backupManager) return this.backupManager
    const vault = this.vault()
    this.backupManager = createFileBackupStore(this.backupsDir, {
      encryption: createVaultEncryption(vault),
      now: this.now,
      generateId: this.generateId
    })
    return this.backupManager
  }

  /** Datasets the exporter should read: the explicit selection or the registry's backup defaults. */
  private selectedDatasetIds(options: CreateBackupOptions): DatasetId[] {
    if (options.datasetIds !== undefined) return [...options.datasetIds]
    return DATASETS.filter((dataset) => dataset.backupByDefault).map((dataset) => dataset.id)
  }
}
