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
 * - **sync** — a read-only status snapshot, the per-dataset scope switches and the per-entity
 *   removal surface, all behind small ports so this module stays Electron-free and unit-testable in
 *   plain Node. Removing one synced item works without the account: the local tombstone commits
 *   first, and only the account purge waits for a connected + unlocked transport.
 *
 * ## Injected ports
 *
 * The concrete profile paths, the settings-backed scope store, the entity exporter/importer and the
 * sync status reader are **not** built here; the IPC registration (`src/main/ipc/data-platform.ts`)
 * is the composition root that supplies them (the real PGlite exporter/importer). That keeps the
 * service free of Electron/`settings.json` imports and lets the tests inject a temporary directory,
 * a fake settings store and a fake exporter/importer.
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
  BackupBytesDto,
  BackupListEntryDto,
  BackupMaintenanceResultDto,
  BackupMaintenanceStateDto,
  BackupManifestSummary,
  BackupRestoreResultDto,
  BackupStoreUsageDto,
  DataPlatformErrorCode,
  DataPlatformFailure,
  DataPlatformResult,
  EnrollPrfRequest,
  ForgetEntityResultDto,
  RestoreVaultFromAccountRequest,
  RestoreVaultFromAccountResultDto,
  SyncAvailabilityDto,
  SyncEntitySummaryDto,
  SyncOutboxMaintenanceDto,
  SyncSchedulerStatusDto,
  SyncScope,
  SyncStatusDto,
  VaultEscrowStatusDto,
  VaultStatusDto
} from '../../../shared/data-platform/api.ts'
import { isBackupError, type BackupErrorCode } from '../backup/errors.ts'
import type {
  BackupMaintenanceState,
  BackupManager,
  BackupManifest,
  BackupPayload,
  BackupStoreUsage,
  RestoredDataset,
  ValidBackupListEntry
} from '../backup/index.ts'
import { isDatasetAdapterError } from '../adapters/local/errors.ts'
import { CloudTransportError } from '../ports/cloud.ts'
import type {
  BackupRegistration,
  ForgetEntityRequest as CloudForgetEntityRequest
} from '../ports/cloud.ts'
import {
  isSyncedEntityError,
  type SyncedEntityStore,
  type SyncedEntitySummary
} from '../ports/synced-entities.ts'
import {
  PRF_OUTPUT_BYTES,
  VaultService,
  createEscrowRecord,
  isVaultError,
  isValidPrfCredentialId,
  isValidPrfOutput,
  openEscrowRecord,
  parseEscrowRecord,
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
 * The production implementation (`PgliteDatasetExporter`) reads the domain tables through the
 * composition root's `getOrm`; `nullExporter` remains available as a test double that returns a
 * valid empty snapshot so the encrypted store path can be exercised without a database.
 */
export interface DatasetExporter {
  exportDatasets(datasets: readonly DatasetId[]): Promise<BackupSnapshot>
  /**
   * Whether this build can export the dataset. When present, the service narrows the *default*
   * backup selection to the supported datasets (a default backup must not fail because a harness
   * dataset is not wired yet); an explicit `datasetIds` request is still passed through and fails
   * with `invalid-argument`.
   */
  supports?(dataset: DatasetId): boolean
}

/** Production placeholder until the entity exporter is wired: an empty snapshot at cursor 0. */
export const nullExporter: DatasetExporter = Object.freeze({
  async exportDatasets(): Promise<BackupSnapshot> {
    return { cursor: 0, datasets: [] }
  }
})

/** Options of one backup import; `replace` defaults to `false` (upsert-only). */
export interface BackupImportOptions {
  /**
   * Delete mapped entities absent from the backup (a full restore instead of an upsert). The
   * caller must have an explicit user confirmation before setting this: unlike a sync snapshot, a
   * replacing restore may remove entities that still have unsent local changes.
   */
  readonly replace?: boolean
}

/** Per-dataset outcome of a restore; `entities` counts the backup payloads that were processed. */
export interface BackupImportDatasetResult {
  readonly id: string
  readonly entities: number
  /** Mapped entities deleted because `replace` was set and the backup does not contain them. */
  readonly deleted: number
}

export interface BackupImportResult {
  readonly datasets: readonly BackupImportDatasetResult[]
  readonly totalEntities: number
  readonly totalDeleted: number
}

/**
 * Port that applies verified backup payloads into the domain tables.
 *
 * The production implementation is `PgliteBackupImporter`; `nullImporter` remains a test double
 * that reports the payload counts without writing anything.
 */
export interface DatasetImporter {
  importDatasets(
    datasets: readonly RestoredDataset[],
    options?: BackupImportOptions
  ): Promise<BackupImportResult>
}

/** Test double: writes nothing and mirrors the verified backup's payload counts. */
export const nullImporter: DatasetImporter = Object.freeze({
  async importDatasets(datasets: readonly RestoredDataset[]): Promise<BackupImportResult> {
    const results = datasets.map((dataset) => ({
      id: dataset.id,
      entities: dataset.entities.length,
      deleted: 0
    }))
    return {
      datasets: results,
      totalEntities: results.reduce((total, dataset) => total + dataset.entities, 0),
      totalDeleted: 0
    }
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

/**
 * The database-backed half of {@link SyncStatusDto}.
 *
 * Kept separate from the live runtime halves (`scheduler`, `availability`) so the reader stays a
 * plain database query and the edition-specific state can come from an injected provider.
 */
export type SyncStatusCounters = Omit<
  SyncStatusDto,
  'scheduler' | 'availability' | 'outboxMaintenance'
>

/** Live sync-runtime state that the connected composition provides and a pristine build does not. */
export interface SyncRuntimeStatus {
  readonly scheduler: SyncSchedulerStatusDto | null
  readonly availability: SyncAvailabilityDto | null
}

/**
 * Port for the local outbox maintenance state (compaction + acknowledged-row pruning).
 *
 * Unlike {@link SyncRuntimeStatusProvider} this is **not** edition-specific: the outbox is plaintext
 * local data in both builds, so the composition root always supplies it. It is still an injected port
 * so `DataPlatformService` stays Electron-free, and it is read lazily because the job is armed only
 * once the database is open. `read()` returns `null` while the job is not scheduled; without the port
 * the DTO omits the field entirely (unit tests, alternate compositions).
 */
export interface OutboxMaintenanceStatusProvider {
  read(): SyncOutboxMaintenanceDto | null
}

/**
 * Port for the live scheduler / data-API state.
 *
 * The data-platform IPC composition root registers a provider (from the connected cloud sync wiring)
 * in `src/main/ipc/data-platform.ts`; a pristine build registers none, so the service reports both
 * runtime halves as `null`. Keeping this a port is what lets the IPC layer stay edition-independent.
 */
export interface SyncRuntimeStatusProvider {
  read(): SyncRuntimeStatus
}

/** Read-only sync counters provider; the production wiring delegates to `getSyncStatus()`. */
export interface SyncStatusReader {
  read(): Promise<SyncStatusCounters>
}

/**
 * Connected account transport as seen by the forget path: just the optional per-entity purge call,
 * so a pristine build never needs the cloud port and an older transport simply omits it.
 */
export interface EntityForgetTransport {
  forgetEntity?(request: CloudForgetEntityRequest): Promise<void>
}

/**
 * Resolves the connected account transport for a forget request.
 *
 * Same delegation pattern as {@link SyncRuntimeStatusProvider}: the connected composition registers
 * a provider (in `src/main/cloud/data-platform-sync.ts`) and a pristine build registers none. The
 * provider reads the live signed-in / unlocked state on every call: forgetting locally must work
 * offline or while locked, only the account purge is skipped (`pending: true`).
 */
export interface EntityForgetTransportProvider {
  read(): EntityForgetTransport | null
}

/**
 * Connected account transport as seen by the backup registration path: the optional metadata
 * read/write/delete endpoints. A pristine build never supplies one, so every local backup reports
 * `registeredToAccount: null`; an older account server simply omits the calls (`putBackup` absent)
 * and the backup store keeps working locally.
 */
export interface BackupAccountTransport {
  putBackup?(record: BackupRegistration): Promise<void>
  deleteBackup?(backupId: string): Promise<void>
  listBackups?(): Promise<readonly string[]>
}

/**
 * Resolves the connected account transport for backup registration.
 *
 * Same delegation pattern as {@link EntityForgetTransportProvider}: the connected composition
 * registers a provider that lazily builds the Lattice transport, and a pristine build registers
 * none. The provider returns `null` while the user is signed out, so a local backup still loads
 * (with an unknown registration state) instead of failing on the account.
 */
export interface BackupAccountTransportProvider {
  get(): Promise<BackupAccountTransport | null> | BackupAccountTransport | null
}

/**
 * Minimal log sink for the best-effort account registration.
 *
 * The service stays Electron-free, so the composition root supplies the `electron-log` adapter. A
 * failure to register is reported at `info` level (it is expected while offline and must not spam
 * warnings); `debug` is used for the successful/idempotent skips.
 */
export interface DataPlatformLogPort {
  info(message: string, error?: unknown): void
  debug(message: string, error?: unknown): void
}

/**
 * Connected account transport as seen by the vault key escrow path: the optional key-record
 * read/write pair. A pristine build never supplies one; an older account server answers the
 * endpoint with `404`/`501`, which the transport maps to `unsupported`.
 */
export interface VaultEscrowTransport {
  putKeyRecord?(record: string): Promise<void>
  getKeyRecord?(): Promise<string | null>
}

/**
 * Resolves the connected account transport used for vault key escrow.
 *
 * Same delegation pattern as {@link EntityForgetTransportProvider}: the connected composition
 * registers a provider that lazily builds the Lattice transport, and a pristine build registers
 * none. The provider is asynchronous because building the transport may need the Lattice client
 * module; it returns `null` when the user is signed out.
 */
export interface VaultEscrowTransportProvider {
  get(): Promise<VaultEscrowTransport | null> | VaultEscrowTransport | null
}

/**
 * Runtime view of the per-profile backup maintenance job (see `app/backup-maintenance-job.ts`).
 *
 * The service stays Electron-free and does not own the lifecycle: the composition root starts the
 * job on unlock, stops it on lock and injects this port so the IPC surface can read its state and
 * trigger a manual cycle. `getState()` returns `null` while the job is not scheduled and
 * `getPausedReason()` (optional) explains a locked/uninitialized profile without reporting it as a
 * failure.
 */
export interface BackupMaintenancePort {
  getState(): BackupMaintenanceState | null
  /** Why the loop is paused (`'vault-locked'`), or `null` while running / explicitly stopped. */
  getPausedReason?(): string | null
  runNow(): Promise<BackupMaintenanceState | null>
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

/** Outcome of {@link DataPlatformService.ensureAccountKey} on a successful sign-in. */
export interface EnsureAccountKeyResult {
  /** This device created and uploaded the account's first escrow record. */
  readonly created: boolean
  /** This device had no key and adopted the account's key. */
  readonly adopted: boolean
}

/** Outcome of the password-less {@link DataPlatformService.prepareDataKey} bootstrap. */
export interface PrepareDataKeyResult {
  /** A new device-local key was provisioned by this call. */
  readonly created: boolean
}

/** Clock and id generator forwarded to the injected backup store factory (deterministic tests). */
export interface BackupStoreFactoryOptions {
  readonly now?: () => number
  readonly generateId?: () => string
}

export interface DataPlatformServiceOptions {
  /** Directory that stores `vault.json` (production: `<userData>/vault`). */
  readonly vaultDir: string
  /**
   * The process-wide vault instance (`vault/runtime.ts`), shared with the cloud sync decorator so
   * exactly one unlocked master key serves the whole process. Omitted in unit tests, which get a
   * private lazily-constructed vault over {@link vaultDir}.
   */
  readonly vaultService?: VaultService
  /**
   * Backup store root (production: `<userData>/backups`).
   *
   * Together with {@link createBackupStore} this is omitted in a pristine build: the backup surface
   * is not part of that edition, so the service creates no store and every backup method answers
   * `unsupported`.
   */
  readonly backupsDir?: string
  /**
   * Builds the encrypted backup store for {@link backupsDir}.
   *
   * Injected by the connected composition (`@backup` seam) and by unit tests, so this module never
   * imports the store implementation and a pristine bundle does not contain it. The clock and id
   * generator are forwarded so deterministic tests keep working.
   */
  readonly createBackupStore?: (
    rootDir: string,
    vault: VaultService,
    options: BackupStoreFactoryOptions
  ) => BackupManager
  /** Persisted scope switches (production: the app `settings.json` store). */
  readonly scopeStore: SyncScopeStore
  /** Entity export port for backups; defaults to `nullExporter` only when no database is wired. */
  readonly exporter?: DatasetExporter
  /** Applies restored backup payloads; defaults to the non-writing `nullImporter`. */
  readonly importer?: DatasetImporter
  /** Read-only sync counters; defaults to an empty snapshot until the sync engine is wired. */
  readonly syncStatusReader?: SyncStatusReader
  /**
   * Live scheduler / data-API state for the status DTO. Supplied by the composition root from the
   * connected sync wiring; omitted (or `null` halves) in a pristine build.
   */
  readonly syncRuntimeStatus?: SyncRuntimeStatusProvider
  /**
   * Local outbox maintenance state for the status DTO. Supplied by the composition root from the
   * edition-independent maintenance job; omitted in unit tests that do not exercise the job.
   */
  readonly outboxMaintenanceStatus?: OutboxMaintenanceStatusProvider
  /**
   * Local per-entity removal store (list + forget). The composition root wires the PGlite
   * implementation; unit tests may inject a fake. Omitted means the entity surface is unavailable.
   */
  readonly syncedEntities?: SyncedEntityStore
  /**
   * Connected transport used to purge a forgotten entity from the account. Omitted in a pristine
   * build, where forgetting still deletes locally and reports the purge as `pending`.
   */
  readonly entityForgetTransport?: EntityForgetTransportProvider
  /**
   * Connected transport for account-side vault key escrow (`PUT/GET /v1/data/key-record`).
   * Omitted in a pristine build, where both escrow channels report `unsupported`.
   */
  readonly vaultEscrowTransport?: VaultEscrowTransportProvider
  /**
   * Connected transport for account-side backup registration (`/v1/data/backups`).
   * Omitted in a pristine build: every backup then reports `registeredToAccount: null` and no
   * account call is made.
   */
  readonly backupAccountTransport?: BackupAccountTransportProvider
  /**
   * Device id recorded in the account backup metadata. Omitted disables registration entirely
   * (the record requires a device id); the local backup store is unaffected.
   */
  readonly deviceId?: () => string
  /** Log sink for the best-effort registration; defaults to a no-op. */
  readonly log?: DataPlatformLogPort
  /**
   * Runtime port of the background backup maintenance job. The composition root starts/stops the
   * job with the vault lifecycle and supplies this view; omitted in unit tests that do not exercise
   * the maintenance surface.
   */
  readonly backupMaintenance?: BackupMaintenancePort
  /** Injectable clock for deterministic tests. */
  readonly now?: () => number
  /** Injectable backup id generator for deterministic tests. */
  readonly generateId?: () => string
}

/** Empty sync counters: the shape the Data Platform page sees before the sync engine is wired. */
const EMPTY_SYNC_COUNTERS: SyncStatusCounters = Object.freeze({
  cursor: 0,
  deviceSeq: 0,
  pending: 0,
  inflight: 0,
  acked: 0,
  stalled: 0,
  stalledTooLarge: 0,
  datasets: Object.freeze([])
})

/** Pristine runtime state: there is no scheduler and no account server. */
export const NO_SYNC_RUNTIME_STATUS: SyncRuntimeStatus = Object.freeze({
  scheduler: null,
  availability: null
})

/** Default log sink: the service may be used in plain Node tests without a logger. */
const NOOP_LOG: DataPlatformLogPort = Object.freeze({
  info(): void {
    // No logger is wired (unit test / alternate composition): the diagnostic is dropped.
  },
  debug(): void {
    // No logger is wired (unit test / alternate composition): the diagnostic is dropped.
  }
})

/**
 * Upper bound for the account round-trip of one catalog refresh.
 *
 * The local catalog is the user-facing list and must not wait on a slow account server. When the
 * refresh exceeds this bound the catalog reports `registeredToAccount: null` (unknown) and the
 * refresh finishes in the background; the next refresh uses its result.
 */
const BACKUP_REGISTRATION_REFRESH_TIMEOUT_MS = 2_000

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

/**
 * Maps an account-transport failure of the escrow path onto the stable IPC union.
 *
 * The transport port is the only network-facing dependency of these methods, so its codes are
 * translated here instead of leaking `CloudTransportError` through IPC: `unauthorized`, `network`
 * and `unsupported` are actionable by the renderer (sign in again / retry / hide the action).
 */
function escrowTransportFailure(error: unknown): DataPlatformResult<never> {
  if (error instanceof CloudTransportError) {
    switch (error.code) {
      case 'unauthorized':
        return failure('unauthorized', error.message)
      case 'unsupported':
        return failure('unsupported', error.message)
      case 'network':
        return failure('network', error.message)
      default:
        return failure('internal', error.message)
    }
  }
  return failure('internal', `The account key escrow operation failed: ${errorMessage(error)}`)
}

function toVaultStatusDto(status: VaultStatus): VaultStatusDto {
  return {
    state: status.state,
    initialized: status.initialized,
    version: status.version,
    slotKinds: [...status.slotKinds],
    prf: {
      available: status.prf.available,
      enrolled: status.prf.enrolled,
      credentialId: status.prf.credentialId
    }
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

/**
 * Projects a backup manifest onto the metadata the account stores so the console can list it.
 *
 * Everything comes from the already-decrypted manifest (entity counts, per-dataset stored bytes and
 * the manifest's own timestamps/version), so registering never re-reads chunk files. `totalBytes`
 * is the on-disk size of the backup's unique chunks (the same figure the catalog shows as
 * "stored"); the encrypted manifest file itself is not included, exactly like the manifest totals.
 * No entity ids, chunk hashes or payload bytes are part of the record.
 */
export function toBackupRegistration(
  manifest: BackupManifest,
  deviceId: string
): BackupRegistration {
  let entityCount = 0
  const datasets = manifest.datasets.map((dataset) => {
    entityCount += dataset.entities
    return {
      dataset: dataset.id,
      entities: dataset.entities,
      bytes: dataset.bytesStored
    }
  })
  return {
    backupId: manifest.id,
    deviceId,
    createdAt: manifest.createdAt,
    formatVersion: manifest.version,
    entityCount,
    totalBytes: manifest.totalStoredBytes,
    datasets
  }
}

/** Copies the manager's exact accounting into the wire DTO (the shapes are identical by design). */
function toBackupStoreUsageDto(usage: BackupStoreUsage): BackupStoreUsageDto {
  return {
    totalBytes: usage.totalBytes,
    chunkBytes: usage.chunkBytes,
    manifestBytes: usage.manifestBytes,
    chunkCount: usage.chunkCount,
    backupCount: usage.backupCount,
    invalidCount: usage.invalidCount
  }
}

/** The state reported while no maintenance job is scheduled (vault locked / before unlock). */
const STOPPED_BACKUP_MAINTENANCE: BackupMaintenanceStateDto = Object.freeze({
  started: false,
  running: false,
  lastRunAt: null,
  nextRunAt: null,
  lastResult: null,
  lastError: null,
  pausedReason: null
})

function toBackupMaintenanceResultDto(
  result: BackupMaintenanceState['lastResult']
): BackupMaintenanceResultDto | null {
  if (result === null) return null
  return {
    verified: result.verified,
    corrupt: result.corrupt,
    deleted: result.deleted,
    freedBytes: result.freedBytes
  }
}

/**
 * Reduces the job state to the wire DTO, adding the "is the loop scheduled" flag and the pause reason.
 *
 * `state === null` means the job layer has no running instance: either the loop is stopped or it is
 * paused because the profile is not usable (locked/uninitialized vault, database opening). The
 * pause reason is reported instead of `lastError` — a paused profile is not a failure. No key
 * material or store path is part of the DTO.
 */
function toBackupMaintenanceStateDto(
  state: BackupMaintenanceState | null,
  pausedReason: string | null = null
): BackupMaintenanceStateDto {
  if (state === null) {
    return pausedReason === null
      ? { ...STOPPED_BACKUP_MAINTENANCE }
      : { ...STOPPED_BACKUP_MAINTENANCE, pausedReason }
  }
  return {
    started: true,
    running: state.running,
    lastRunAt: state.lastRunAt,
    nextRunAt: state.nextRunAt,
    lastResult: toBackupMaintenanceResultDto(state.lastResult),
    lastError: state.lastError,
    pausedReason: null
  }
}

/** Options for `createBackup`; the payload list itself is the first argument. */
export interface CreateBackupOptions {
  /** Narrow the backup to these datasets; omitted = the registry's `backupByDefault` selection. */
  readonly datasetIds?: readonly DatasetId[]
}

/** Options for `restoreBackup`. */
export interface RestoreBackupOptions {
  /**
   * Replace dataset content instead of upserting: mapped entities absent from the backup are
   * deleted. Defaults to `false`; the caller must confirm this explicitly with the user.
   */
  readonly replace?: boolean
}

function isBackupId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

/** Portable sync ids are UUIDs (`data_entity_map.sync_id`); validate the shape before any query. */
const ENTITY_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isEntityId(value: unknown): value is string {
  return typeof value === 'string' && ENTITY_ID_RE.test(value)
}

/** Maps a local synced-entity failure onto the stable IPC union. */
function syncedEntityFailure(error: unknown): DataPlatformResult<never> {
  if (isSyncedEntityError(error)) return failure(error.code, error.message)
  return failure('internal', `The entity operation failed: ${errorMessage(error)}`)
}

function toEntitySummaryDto(entity: SyncedEntitySummary): SyncEntitySummaryDto {
  return { entityId: entity.entityId, title: entity.title, updatedAt: entity.updatedAt }
}

export class DataPlatformService {
  private readonly vaultDir: string
  /** Backup store root; `null` in a pristine build, where the backup surface is absent. */
  private readonly backupsDir: string | null
  /** Builds the encrypted backup store; `null` when this edition has no backup surface. */
  private readonly createBackupStore:
    | ((rootDir: string, vault: VaultService, options: BackupStoreFactoryOptions) => BackupManager)
    | null
  private readonly scopeStore: SyncScopeStore
  private readonly exporter: DatasetExporter
  private readonly importer: DatasetImporter
  private readonly syncStatusReader: SyncStatusReader
  private readonly syncRuntimeStatus: SyncRuntimeStatusProvider | null
  private readonly outboxMaintenanceStatus: OutboxMaintenanceStatusProvider | null
  private readonly syncedEntities: SyncedEntityStore | null
  private readonly entityForgetTransport: EntityForgetTransportProvider | null
  private readonly vaultEscrowTransport: VaultEscrowTransportProvider | null
  private readonly backupAccountTransport: BackupAccountTransportProvider | null
  private readonly deviceId: (() => string) | null
  private readonly log: DataPlatformLogPort
  /**
   * Per-backup account registration state: `true` = registered, `false` = known local-only, absent
   * = unknown. Cleared whenever the account list cannot be read, so an offline/unsupported account
   * reports `null` instead of a stale flag.
   */
  private readonly backupRegistration = new Map<string, boolean>()
  private readonly backupMaintenance: BackupMaintenancePort | null
  private readonly now: (() => number) | undefined
  private readonly generateId: (() => string) | undefined
  /** The shared process-wide vault, or the private lazily constructed one in unit tests. */
  private vaultService: VaultService | null
  /** Lazily constructed together with the vault encryption port. */
  private backupManager: BackupManager | null = null

  constructor(options: DataPlatformServiceOptions) {
    if (!options || typeof options !== 'object') {
      throw new Error('DataPlatformService requires an options object')
    }
    if (typeof options.vaultDir !== 'string' || options.vaultDir.length === 0) {
      throw new Error('DataPlatformService requires a vault directory')
    }
    if (
      options.backupsDir !== undefined &&
      (typeof options.backupsDir !== 'string' || options.backupsDir.length === 0)
    ) {
      throw new Error(
        'DataPlatformService requires a non-empty backup store directory when one is given'
      )
    }
    if ((options.backupsDir === undefined) !== (options.createBackupStore === undefined)) {
      throw new Error(
        'DataPlatformService requires backupsDir and createBackupStore together (or neither)'
      )
    }
    if (
      !options.scopeStore ||
      typeof options.scopeStore.readScope !== 'function' ||
      typeof options.scopeStore.writeScope !== 'function'
    ) {
      throw new Error('DataPlatformService requires a SyncScopeStore')
    }
    this.vaultDir = options.vaultDir
    this.vaultService = options.vaultService ?? null
    this.backupsDir = options.backupsDir ?? null
    this.createBackupStore = options.createBackupStore ?? null
    this.scopeStore = options.scopeStore
    this.exporter = options.exporter ?? nullExporter
    this.importer = options.importer ?? nullImporter
    this.syncStatusReader =
      options.syncStatusReader ??
      Object.freeze({
        async read(): Promise<SyncStatusCounters> {
          return EMPTY_SYNC_COUNTERS
        }
      })
    this.syncRuntimeStatus = options.syncRuntimeStatus ?? null
    this.outboxMaintenanceStatus = options.outboxMaintenanceStatus ?? null
    this.syncedEntities = options.syncedEntities ?? null
    this.entityForgetTransport = options.entityForgetTransport ?? null
    this.vaultEscrowTransport = options.vaultEscrowTransport ?? null
    this.backupAccountTransport = options.backupAccountTransport ?? null
    this.deviceId = options.deviceId ?? null
    this.log = options.log ?? NOOP_LOG
    this.backupMaintenance = options.backupMaintenance ?? null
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

  /**
   * Enrolls a WebAuthn PRF unlock factor on the unlocked vault.
   *
   * The renderer performs the platform-authenticator assertion and passes the 32-byte PRF output
   * once; the vault wraps the live master key with a KEK derived from it and persists only the
   * public credential id. Re-enrolling the same credential id is an idempotent success (`added:
   * false` in the core), which makes a retried IPC call safe.
   */
  async enrollPrf(request: EnrollPrfRequest): Promise<DataPlatformResult<VaultStatusDto>> {
    if (!isPlainRecord(request)) {
      return failure('invalid-argument', 'A WebAuthn PRF enrollment request is required')
    }
    const credentialId = request['credentialId']
    const prfOutput = request['prfOutput']
    if (!isValidPrfCredentialId(credentialId)) {
      return failure('invalid-argument', 'A non-empty WebAuthn credential id is required')
    }
    if (!isValidPrfOutput(prfOutput)) {
      return failure(
        'invalid-argument',
        `A WebAuthn PRF output must be ${PRF_OUTPUT_BYTES} bytes encoded as base64 or base64url`
      )
    }
    try {
      await this.vault().addPrfSlot({ credentialId, prfOutput })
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

  // ── Account-side vault key escrow ────────────────────────────────────────────────────────────

  /**
   * Read-only account escrow state for the vault panel.
   *
   * The escrow record itself is never returned: it is ciphertext, but keeping it out of IPC keeps
   * the surface small and prevents the renderer from ever handling key material. A pristine build
   * (no connected transport) reports `unsupported`; an account without a record reports
   * `recordExists: false`, which the panel uses to hide the restore action.
   */
  async getVaultEscrowStatus(): Promise<DataPlatformResult<VaultEscrowStatusDto>> {
    let transport: VaultEscrowTransport | null
    try {
      transport = await this.resolveVaultEscrowTransport()
    } catch (error) {
      return escrowTransportFailure(error)
    }
    if (!transport) {
      return failure('unsupported', 'No connected account transport is available in this build')
    }
    const read = transport.getKeyRecord
    if (typeof read !== 'function') {
      return failure('unsupported', 'The account transport does not support key records')
    }
    try {
      const record = await read.call(transport)
      let keyMatches: boolean | null = null
      if (record !== null) {
        try {
          const keyId = parseEscrowRecord(record).keyId
          const localKeyId = this.vault().keyId
          keyMatches = keyId && localKeyId ? keyId === localKeyId : null
        } catch {
          // A malformed record is reported as existing; key identity is simply unknown here.
          keyMatches = null
        }
      }
      return success({
        available: true,
        recordExists: record !== null,
        // Restoring is only meaningful when this device has no key at all; a device-key profile
        // already uses the account key and is unlocked.
        restorable: record !== null && !this.vault().hasMasterKey,
        keyMatches
      })
    } catch (error) {
      return escrowTransportFailure(error)
    }
  }

  /**
   * Password-less data-key bootstrap for a signed-in session (startup / sync start / backup page).
   *
   * `ensureAccountKey` needs the account password, which exists only during an interactive sign-in.
   * This is the other half: a **restored** session must still become usable without asking the user
   * to log in again, but it must not silently create a second encryption identity when the account
   * already escrows one (that would make the account's other devices unable to decrypt this
   * device's payloads).
   *
   * Rules:
   * - key already installed: ready;
   * - a real vault exists but is locked: `vault-locked` (the user unlocks with a factor);
   * - the account escrow record exists (verified through the read-only status channel): do **not**
   *   generate a key; report `vault-uninitialized` and let the user restore the account key / sign
   *   in again (adoption is impossible without the account password);
   * - the account status cannot be verified (offline / server error): fail closed with that code;
   * - no record (or no account transport at all, e.g. pristine): provision a device key and use it.
   */
  async prepareDataKey(): Promise<DataPlatformResult<PrepareDataKeyResult>> {
    const vault = this.vault()
    if (vault.status.state === 'unlocked') return success({ created: false })
    if (vault.status.initialized) {
      return failure(
        'vault-locked',
        'The vault is locked; unlock it before using backups or sync'
      )
    }

    const escrow = await this.getVaultEscrowStatus()
    if (escrow.ok) {
      if (escrow.data.available && escrow.data.recordExists) {
        return failure(
          'vault-uninitialized',
          'This account already holds a data key; restore it from Settings → System data → Vault or sign in again'
        )
      }
    } else if (escrow.code !== 'unsupported') {
      return failure(
        escrow.code,
        'The account data key could not be verified; sign in again to use backups and sync'
      )
    }

    let created = false
    try {
      created = await vault.ensureMasterKey()
    } catch (error) {
      this.log.debug('[DataPlatform] Data key provisioning failed:', error)
    }
    if (!created) {
      return failure(
        'vault-uninitialized',
        'No secure storage is available for a data key; initialize a vault first'
      )
    }
    return success({ created: true })
  }

  /**
   * Makes the account's data key and the local one the same identity, at sign-in.
   *
   * This is the account-rooted half of key custody and it runs on **every** sign-in, not only the
   * first:
   *
   * - no record yet: provision a local key if needed and upload the wrap under the account password,
   *   closing the old "the vault was created after the last sign-in, so its key was never escrowed"
   *   data-loss window;
   * - a record exists and this device has no key (fresh machine, or a profile that never created a
   *   vault): adopt the account key instead of generating a new one, so every device shares one
   *   encryption identity;
   * - a record exists and the local key differs: **stop**. `key-mismatch` is returned and the caller
   *   must not start syncing, because pushing with a foreign key would silently make the account's
   *   data unreadable on the other devices.
   *
   * The account password is used only to wrap/unwrap the record; it is never stored or logged.
   */
  async ensureAccountKey(
    accountPassword: string
  ): Promise<DataPlatformResult<EnsureAccountKeyResult>> {
    if (typeof accountPassword !== 'string' || accountPassword.length === 0) {
      return failure('invalid-argument', 'A non-empty account password is required')
    }
    let transport: VaultEscrowTransport | null
    try {
      transport = await this.resolveVaultEscrowTransport()
    } catch (error) {
      return escrowTransportFailure(error)
    }
    if (!transport) {
      return failure('unsupported', 'No connected account transport is available in this build')
    }
    const read = transport.getKeyRecord
    const write = transport.putKeyRecord
    if (typeof read !== 'function' || typeof write !== 'function') {
      return failure('unsupported', 'The account transport does not support key records')
    }

    const vault = this.vault()
    let record: string | null
    try {
      record = await read.call(transport)
    } catch (error) {
      return escrowTransportFailure(error)
    }

    if (record !== null) {
      let parsed: ReturnType<typeof parseEscrowRecord>
      try {
        parsed = parseEscrowRecord(record)
      } catch (error) {
        return vaultFailure(error)
      }
      if (vault.hasMasterKey) {
        const localKeyId = vault.keyId
        if (parsed.keyId) {
          if (localKeyId !== parsed.keyId) {
            return failure(
              'key-mismatch',
              'The local data key differs from the account escrow record; sync is paused until the conflict is resolved'
            )
          }
        } else {
          // Legacy (version 1) record: the key id is not stored, so authenticate the wrap once.
          let remoteKey: Buffer
          try {
            remoteKey = await openEscrowRecord(record, accountPassword)
          } catch (error) {
            return vaultFailure(error)
          }
          try {
            if (!vault.matchesMasterKey(remoteKey)) {
              return failure(
                'key-mismatch',
                'The local data key differs from the account escrow record; sync is paused until the conflict is resolved'
              )
            }
          } finally {
            remoteKey.fill(0)
          }
        }
        return success({ created: false, adopted: false })
      }
      if (vault.status.initialized) {
        // A vault exists but is locked (no device copy): its key can only be compared after a
        // factor unlock. Sign-in stays successful; sync waits for that unlock.
        return success({ created: false, adopted: false })
      }
      let remoteKey: Buffer
      try {
        remoteKey = await openEscrowRecord(record, accountPassword)
      } catch (error) {
        return vaultFailure(error)
      }
      try {
        await vault.installDataKey(remoteKey)
      } finally {
        remoteKey.fill(0)
      }
      return success({ created: false, adopted: true })
    }

    if (!(await vault.ensureMasterKey())) {
      return failure(
        'vault-uninitialized',
        'No data key could be provisioned in this profile; initialize a vault first'
      )
    }
    const masterKey = vault.exportMasterKeyForEscrow()
    let created: string
    try {
      created = await createEscrowRecord(masterKey, accountPassword, { now: this.now })
    } catch (error) {
      return vaultFailure(error)
    } finally {
      masterKey.fill(0)
    }
    try {
      await write.call(transport, created)
    } catch (error) {
      return escrowTransportFailure(error)
    }
    return success({ created: true, adopted: false })
  }

  /**
   * Restores the local vault on a second computer from the account's escrow record.
   *
   * The account password opens the record and yields the master key the account's synced payloads
   * were encrypted with; the new local passphrase wraps that same key into a normal vault (passphrase
   * + recovery-code slots), so nothing has to be re-encrypted. The recovery code is returned once;
   * the master key never leaves the main process.
   *
   * Failures are typed: `unsupported` without a connected transport, `not-found` when the account
   * has no record, `invalid-factor` for a wrong account password, `vault-already-initialized` when
   * a local vault already exists.
   */
  async restoreVaultFromAccount(
    request: RestoreVaultFromAccountRequest
  ): Promise<DataPlatformResult<RestoreVaultFromAccountResultDto>> {
    if (!isPlainRecord(request)) {
      return failure('invalid-argument', 'A vault restore request is required')
    }
    const accountPassword = request['accountPassword']
    const newPassphrase = request['newPassphrase']
    if (typeof accountPassword !== 'string' || accountPassword.length === 0) {
      return failure('invalid-argument', 'A non-empty account password is required')
    }
    if (typeof newPassphrase !== 'string' || newPassphrase.length === 0) {
      return failure('invalid-argument', 'A non-empty new passphrase is required')
    }
    const vault = this.vault()
    if (vault.status.initialized) {
      return failure(
        'vault-already-initialized',
        'A vault already exists in this profile directory; restore is only possible before initialization'
      )
    }
    let transport: VaultEscrowTransport | null
    try {
      transport = await this.resolveVaultEscrowTransport()
    } catch (error) {
      return escrowTransportFailure(error)
    }
    if (!transport) {
      return failure('unsupported', 'No connected account transport is available in this build')
    }
    const read = transport.getKeyRecord
    if (typeof read !== 'function') {
      return failure('unsupported', 'The account transport does not support key records')
    }
    try {
      const record = await read.call(transport)
      if (record === null) {
        return failure('not-found', 'The account has no stored vault key escrow record')
      }
      let masterKey: Buffer
      try {
        masterKey = await openEscrowRecord(record, accountPassword)
      } catch (error) {
        // Wrong password / tampered record: never leak which part failed.
        return vaultFailure(error)
      }
      try {
        const adopted = await vault.adoptMasterKey(masterKey, newPassphrase)
        return success({
          recoveryCode: adopted.recoveryCode,
          status: toVaultStatusDto(vault.status)
        })
      } finally {
        masterKey.fill(0)
      }
    } catch (error) {
      if (isVaultError(error)) return vaultFailure(error)
      return escrowTransportFailure(error)
    }
  }

  // ── Backups ─────────────────────────────────────────────────────────────────────────────────

  /**
   * Backup catalog, newest first; unreadable backups are reported as invalid entries.
   *
   * Every call also refreshes the per-backup account registration state: it reads the account's
   * registered backup ids (when a connected transport exists) and registers any local backup the
   * account does not know yet, so backups created offline/before this feature converge. The refresh
   * is best effort — a pristine build, a signed-out/offline account or an older server reports
   * `registeredToAccount: null` and never fails the local catalog.
   */
  async listBackups(): Promise<DataPlatformResult<BackupListEntryDto[]>> {
    const locked = await this.backupGate('list backups')
    if (locked) return locked
    try {
      const entries = await this.backupStore().list()
      await this.refreshAccountBackupRegistration(
        entries.filter((entry): entry is ValidBackupListEntry => entry.valid)
      )
      return success(
        entries.map((entry): BackupListEntryDto => {
          if (entry.valid) {
            return {
              valid: true,
              id: entry.id,
              pinned: entry.pinned,
              registeredToAccount: this.backupRegistration.get(entry.id) ?? null,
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
   * `datasets` is the explicit payload list used by tests; when it is omitted the configured
   * `DatasetExporter` reads the selected datasets from the database. The renderer never supplies
   * payloads. Datasets the exporter does not support are dropped from the *default* selection (a
   * backup covers what this build can produce); an explicit unsupported `datasetIds` entry fails
   * with `invalid-argument`.
   *
   * After the local backup commits, its metadata is registered on the account when a connected
   * transport is available. That step is best effort: a failure is logged and the backup is still
   * created (and reported as local-only by the catalog).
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
    const locked = await this.backupGate('create a backup')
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
      // The local backup is committed; publishing its metadata to the account is best effort and
      // can never fail the creation (offline, signed out or an older server leaves it local-only).
      await this.registerBackupWithAccount(manifest)
      return success(toBackupManifestSummary(manifest))
    } catch (error) {
      // A dataset this build cannot export is a bad request, not a storage failure.
      if (isDatasetAdapterError(error)) {
        return failure(
          error.code === 'invalid-payload' ? 'backup-invalid' : 'invalid-argument',
          error.message
        )
      }
      return backupFailure(error)
    }
  }

  /**
   * Verifies one backup and applies its payloads into the domain tables.
   *
   * Every chunk hash and AEAD tag is verified before anything is applied, so a tampered or
   * incomplete backup fails before the first write. The restored payloads are **not** sent to the
   * renderer: the injected `DatasetImporter` writes them locally and this method returns counts and
   * sizes only.
   *
   * `options.replace` defaults to `false` (upsert-only). It must only be set after an explicit user
   * confirmation, because a replacing restore also deletes mapped entities the backup no longer
   * contains — including entities that still have unsent local changes.
   */
  async restoreBackup(
    id: string,
    options: RestoreBackupOptions = {}
  ): Promise<DataPlatformResult<BackupRestoreResultDto>> {
    if (!isBackupId(id)) {
      return failure('invalid-argument', 'A backup id is required')
    }
    const replace = options.replace ?? false
    if (typeof replace !== 'boolean') {
      return failure('invalid-argument', 'replace must be a boolean')
    }
    const locked = await this.backupGate('restore a backup')
    if (locked) return locked
    try {
      const restored = await this.backupStore().restore(id)
      const imported = await this.importer.importDatasets(restored, { replace })
      const appliedByDataset = new Map(
        imported.datasets.map((dataset) => [dataset.id, dataset.entities])
      )
      let totalEntities = 0
      let totalUncompressedBytes = 0
      const datasets = restored.map((dataset) => {
        let bytesUncompressed = 0
        for (const entity of dataset.entities) {
          bytesUncompressed += payloadByteLength(entity.payload)
        }
        const entities = appliedByDataset.get(dataset.id) ?? dataset.entities.length
        totalEntities += entities
        totalUncompressedBytes += bytesUncompressed
        return {
          id: dataset.id,
          entities,
          bytesUncompressed
        }
      })
      return success({ id, datasets, totalEntities, totalUncompressedBytes })
    } catch (error) {
      // A verified backup whose payloads cannot be applied is invalid for this build.
      if (isDatasetAdapterError(error)) {
        return failure(
          error.code === 'invalid-argument' ? 'invalid-argument' : 'backup-invalid',
          error.message
        )
      }
      return backupFailure(error)
    }
  }

  /**
   * Deletes one backup directory. Pinned backups are refused (`backup-pinned`) unless the user
   * unpins them first; chunks are reclaimed by `garbageCollect()`, not by this call.
   *
   * After the local delete commits, the account registration is removed too (best effort: an
   * offline or unsupported account leaves a stale console row for the next refresh/registration
   * reconciliation, but never fails the delete).
   */
  async deleteBackup(id: string): Promise<DataPlatformResult<{ id: string }>> {
    if (!isBackupId(id)) {
      return failure('invalid-argument', 'A backup id is required')
    }
    const locked = await this.backupGate('delete a backup')
    if (locked) return locked
    try {
      await this.backupStore().delete(id)
      this.backupRegistration.delete(id)
      await this.unregisterBackupFromAccount(id)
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
    const locked = await this.backupGate('pin a backup')
    if (locked) return locked
    try {
      await this.backupStore().pin(id, pinned)
      return success({ id, pinned })
    } catch (error) {
      return backupFailure(error)
    }
  }

  /**
   * Exact on-disk usage of the backup store: unique chunk files plus manifest files.
   *
   * This is the storage figure the Overview shows. The naive alternative — summing each manifest's
   * `totalStoredBytes` — counts a chunk once per backup that references it, so it overstates usage.
   */
  async getBackupStoreUsage(): Promise<DataPlatformResult<BackupStoreUsageDto>> {
    const locked = await this.backupGate('measure the backup store usage')
    if (locked) return locked
    try {
      return success(toBackupStoreUsageDto(await this.backupStore().getStoreUsage()))
    } catch (error) {
      return backupFailure(error)
    }
  }

  /**
   * Bytes that deleting this backup and running garbage collection would actually free: its own
   * files plus the chunks no other readable backup references. Shared chunks are not counted.
   */
  async backupBytes(id: string): Promise<DataPlatformResult<BackupBytesDto>> {
    if (!isBackupId(id)) {
      return failure('invalid-argument', 'A backup id is required')
    }
    const locked = await this.backupGate('measure the storage of a backup')
    if (locked) return locked
    try {
      return success({ id, bytes: await this.backupStore().backupBytes(id) })
    } catch (error) {
      return backupFailure(error)
    }
  }

  /**
   * Status of the background maintenance loop.
   *
   * Deliberately not vault-gated: the state is runtime metadata (timestamps and counters, no keys
   * and no payload). While the vault is locked the loop is paused, so the call reports a paused
   * state (`pausedReason`, `lastError: null`) instead of turning the Overview into a `vault-locked`
   * failure.
   */
  getBackupMaintenanceState(): DataPlatformResult<BackupMaintenanceStateDto> {
    try {
      const port = this.backupMaintenance
      const state = port?.getState() ?? null
      let pausedReason: string | null = null
      if (state === null && port?.getPausedReason) {
        try {
          pausedReason = port.getPausedReason()
        } catch {
          // A broken pause probe must not fail the status read: report "stopped" instead.
          pausedReason = null
        }
      }
      return success(toBackupMaintenanceStateDto(state, pausedReason))
    } catch (error) {
      return failure(
        'internal',
        `Failed to read the backup maintenance state: ${errorMessage(error)}`
      )
    }
  }

  /**
   * Runs one maintenance cycle now (verify newest → retention → garbage collection) and resolves
   * with the post-run state. Requires an unlocked vault: the cycle reads chunks through the vault
   * key and may delete backups / reclaim chunks.
   */
  async runBackupMaintenance(): Promise<DataPlatformResult<BackupMaintenanceStateDto>> {
    const locked = await this.backupGate('run backup maintenance')
    if (locked) return locked
    const port = this.backupMaintenance
    if (!port) {
      return failure('internal', 'The backup maintenance job is not wired in this build')
    }
    try {
      const state = await port.runNow()
      if (state === null) {
        return failure('internal', 'The backup maintenance job is not running')
      }
      return success(toBackupMaintenanceStateDto(state))
    } catch (error) {
      return failure('internal', `The backup maintenance run failed: ${errorMessage(error)}`)
    }
  }

  /**
   * The process-wide backup store used by the backup channels.
   *
   * Exposed so the composition root binds the maintenance job to the same store — and therefore the
   * same vault encryption — instead of constructing a second manager over the same directory.
   */
  getBackupStore(): BackupManager {
    return this.backupStore()
  }

  // ── Sync ────────────────────────────────────────────────────────────────────────────────────

  /**
   * Read-only sync snapshot: the database counters plus the live scheduler / data-API state and the
   * local outbox maintenance state.
   *
   * The runtime halves come from the injected {@link SyncRuntimeStatusProvider}; without one (a
   * pristine build) they are `null`, which is also what the renderer uses to hide the live rows. The
   * `outboxMaintenance` field is only present when the composition root wires the local maintenance
   * job (both editions); a pristine build still reports it, because the outbox exists there too.
   */
  async syncStatus(): Promise<DataPlatformResult<SyncStatusDto>> {
    try {
      const counters = await this.syncStatusReader.read()
      const runtime = this.syncRuntimeStatus?.read() ?? NO_SYNC_RUNTIME_STATUS
      const status: SyncStatusDto = {
        ...counters,
        scheduler: runtime.scheduler ?? null,
        availability: runtime.availability ?? null
      }
      if (!this.outboxMaintenanceStatus) return success(status)
      return success({ ...status, outboxMaintenance: this.readOutboxMaintenance() })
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

  // ── Synced entities (remove one item from sync) ─────────────────────────────────────────────

  /**
   * Lists the mapped entities of one dataset for the "Synced items" picker.
   *
   * Only documents and todos are supported in this build; the store enforces the same list and caps
   * the result, so an IPC reply never grows with the database size. Plugin datasets are refused
   * (`unsupported-dataset`) rather than leaking arbitrary tables into the renderer.
   */
  async listSyncedEntities(request: unknown): Promise<DataPlatformResult<SyncEntitySummaryDto[]>> {
    if (!isPlainRecord(request)) {
      return failure('invalid-argument', 'An entity list request is required')
    }
    const dataset = request['dataset']
    if (typeof dataset !== 'string' || !isDatasetId(dataset)) {
      return failure('invalid-argument', 'The request must name a registry dataset id')
    }
    const store = this.syncedEntities
    if (!store) return failure('internal', 'The synced entity store is not wired in this build')
    try {
      const entities = await store.list(dataset)
      return success(entities.map(toEntitySummaryDto))
    } catch (error) {
      return syncedEntityFailure(error)
    }
  }

  /**
   * Removes one item from sync: deletes the local row, queues the delete change and writes the
   * forgotten marker in one transaction, then asks the account to purge the entity.
   *
   * The local half never depends on the account: when no transport is available (pristine build,
   * signed out, locked vault, older server) the result is still `ok` with `pending: true`. The
   * queued change is pushed later and the local tombstone ignores inbound upserts meanwhile. When
   * the account purge succeeds the queued tombstone is acknowledged instead of pushed, because the
   * server already removed the entity and its history.
   */
  async forgetEntity(request: unknown): Promise<DataPlatformResult<ForgetEntityResultDto>> {
    if (!isPlainRecord(request)) {
      return failure('invalid-argument', 'A forget request is required')
    }
    const dataset = request['dataset']
    const entityId = request['entityId']
    if (typeof dataset !== 'string' || !isDatasetId(dataset)) {
      return failure('invalid-argument', 'The request must name a registry dataset id')
    }
    if (!isEntityId(entityId)) {
      return failure('invalid-argument', 'entityId must be a portable sync id (UUID)')
    }
    const store = this.syncedEntities
    if (!store) return failure('internal', 'The synced entity store is not wired in this build')

    try {
      await store.forget(dataset, entityId)
    } catch (error) {
      return syncedEntityFailure(error)
    }

    // From here on the removal is already durable locally; a cloud failure must never surface as a
    // failed removal, only as "the account purge is still pending".
    const transport = this.entityForgetTransport?.read() ?? null
    const purge = transport?.forgetEntity
    if (!transport || typeof purge !== 'function') {
      return success({ dataset, entityId, pending: true })
    }
    try {
      await purge.call(transport, { dataset, entityId })
    } catch {
      return success({ dataset, entityId, pending: true })
    }
    try {
      await store.confirmForgotten(dataset, entityId)
    } catch (error) {
      return failure(
        'internal',
        `The entity was purged but its local queue could not settle: ${errorMessage(error)}`
      )
    }
    return success({ dataset, entityId, pending: false })
  }

  // ── Internals ───────────────────────────────────────────────────────────────────────────────

  /**
   * Reads the local outbox maintenance state.
   *
   * A failing provider lowers to "not scheduled" (`null`) instead of failing the whole sync-status
   * response: the status page must keep showing the counters even if the maintenance job is wedged.
   */
  private readOutboxMaintenance(): SyncOutboxMaintenanceDto | null {
    try {
      return this.outboxMaintenanceStatus?.read() ?? null
    } catch {
      return null
    }
  }

  /**
   * Key gate for the backup surface.
   *
   * Backups need a data key, not a user-created vault: a profile whose key lives in the OS keystore
   * (zero-setup) or was adopted from the account can back up immediately. The gate therefore uses
   * the password-less bootstrap (`prepareDataKey`), which also refuses to mint a fresh identity when
   * the account already escrows another key. Only a real locked vault reports `vault-locked`; a
   * profile with no key source reports `vault-uninitialized`.
   */
  private async backupGate(operation: string): Promise<DataPlatformFailure | null> {
    if (this.backupsDir === null || this.createBackupStore === null) {
      // A pristine build ships no backup store and registers no backup channel; the guard keeps a
      // direct service call from provisioning a data key for a surface the edition does not have.
      return {
        ok: false,
        code: 'unsupported',
        message: 'Backups are not available in this build'
      }
    }
    const prepared = await this.prepareDataKey()
    if (!prepared.ok) {
      // Keep the actionable code/message from the bootstrap; append the operation for diagnostics.
      return {
        ok: false,
        code: prepared.code,
        message: `${prepared.message} (while trying to ${operation})`
      }
    }
    if (this.vault().status.state !== 'unlocked') {
      return {
        ok: false,
        code: 'vault-locked',
        message: `The vault is locked; unlock it before trying to ${operation}`
      }
    }
    return null
  }

  private vault(): VaultService {
    // The injected instance is the process-wide one shared with the sync decorator; the fallback
    // keeps `DataPlatformService` self-contained for unit tests that pass only `vaultDir`.
    this.vaultService ??= new VaultService({ vaultDir: this.vaultDir, now: this.now })
    return this.vaultService
  }

  /**
   * Resolves the connected transport for key escrow, or `null` when this build has none / the user
   * is signed out. A provider failure is surfaced to the caller (network/internal), never silently
   * treated as "no record exists".
   */
  private async resolveVaultEscrowTransport(): Promise<VaultEscrowTransport | null> {
    const provider = this.vaultEscrowTransport
    if (!provider) return null
    return await provider.get()
  }

  /**
   * Resolves the connected account transport for backup registration, or `null` when this build has
   * none / the user is signed out. A provider failure means "no account right now": the catalog must
   * never fail because the registration wiring did.
   */
  private async resolveBackupAccountTransport(): Promise<BackupAccountTransport | null> {
    const provider = this.backupAccountTransport
    if (!provider) return null
    try {
      return await provider.get()
    } catch (error) {
      this.log.debug(
        '[DataPlatform] The account transport for backup registration is unavailable',
        error
      )
      return null
    }
  }

  /** The device id to record, or `null` when the composition root did not supply one. */
  private backupDeviceId(): string | null {
    const read = this.deviceId
    if (!read) return null
    try {
      const id = read()
      return typeof id === 'string' && id.length > 0 ? id : null
    } catch (error) {
      this.log.debug(
        '[DataPlatform] The device id could not be read; registration is skipped',
        error
      )
      return null
    }
  }

  /**
   * Refreshes the per-backup registration flags from the account and converges local backups that
   * the account does not know yet.
   *
   * Bounded and best effort: the local catalog is returned even when the account is unreachable or
   * slow (see {@link BACKUP_REGISTRATION_REFRESH_TIMEOUT_MS}); the state is cleared (reported as
   * `null`, i.e. unknown) when there is no connected transport, the account is unreachable, or the
   * server has no backup endpoint, because a stale "registered" flag while offline would mislead.
   */
  private async refreshAccountBackupRegistration(
    entries: readonly ValidBackupListEntry[]
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.refreshAccountBackupRegistrationNow(entries),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, BACKUP_REGISTRATION_REFRESH_TIMEOUT_MS)
          // Never keep the process alive just for the registration refresh bound.
          timer.unref?.()
        })
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * The actual registration refresh. Never throws and never fails the local list: a local backup
   * missing from a successful account list is registered once per refresh, while one already known
   * to be registered (this session, including a just-created one) is skipped so repeated refreshes
   * do not issue duplicate `PUT`s.
   */
  private async refreshAccountBackupRegistrationNow(
    entries: readonly ValidBackupListEntry[]
  ): Promise<void> {
    const transport = await this.resolveBackupAccountTransport()
    const list = transport?.listBackups
    if (!transport || typeof list !== 'function') {
      this.backupRegistration.clear()
      return
    }
    let registeredIds: Set<string>
    try {
      registeredIds = new Set(await list.call(transport))
    } catch (error) {
      this.backupRegistration.clear()
      this.log.debug(
        '[DataPlatform] The account backup list could not be read; registration state is unknown',
        error
      )
      return
    }
    for (const entry of entries) {
      if (registeredIds.has(entry.id)) {
        this.backupRegistration.set(entry.id, true)
        continue
      }
      // Already accepted by the account this session: the list may lag a moment behind the write.
      // A previous failure (`false`) is retried on the next refresh.
      if (this.backupRegistration.get(entry.id) === true) continue
      await this.registerBackupWithTransport(transport, entry.manifest)
    }
    for (const id of [...this.backupRegistration.keys()]) {
      if (!entries.some((entry) => entry.id === id)) this.backupRegistration.delete(id)
    }
  }

  /**
   * Registers one just-created backup with the account. Best effort by contract: the local backup is
   * already committed, so any account failure only logs and leaves the backup local-only.
   */
  private async registerBackupWithAccount(manifest: BackupManifest): Promise<void> {
    const transport = await this.resolveBackupAccountTransport()
    if (!transport) return
    if (typeof transport.putBackup !== 'function') return
    await this.registerBackupWithTransport(transport, manifest)
  }

  /**
   * Publishes one backup's manifest metadata. A failure records the backup as local-only (`false` in
   * the catalog) and is logged at info level; it never propagates to the caller.
   */
  private async registerBackupWithTransport(
    transport: BackupAccountTransport,
    manifest: BackupManifest
  ): Promise<void> {
    const put = transport.putBackup
    if (typeof put !== 'function') return
    const deviceId = this.backupDeviceId()
    if (deviceId === null) return
    try {
      await put.call(transport, toBackupRegistration(manifest, deviceId))
      this.backupRegistration.set(manifest.id, true)
      this.log.debug(`[DataPlatform] Backup ${manifest.id} registered to the account`)
    } catch (error) {
      this.backupRegistration.set(manifest.id, false)
      this.log.info(
        `[DataPlatform] Backup ${manifest.id} is local-only: account registration failed`,
        error
      )
    }
  }

  /** Removes one backup's account registration. Best effort: the local delete already committed. */
  private async unregisterBackupFromAccount(backupId: string): Promise<void> {
    const transport = await this.resolveBackupAccountTransport()
    const remove = transport?.deleteBackup
    if (!transport || typeof remove !== 'function') return
    try {
      await remove.call(transport, backupId)
      this.log.debug(`[DataPlatform] Backup ${backupId} unregistered from the account`)
    } catch (error) {
      this.log.info(
        `[DataPlatform] Backup ${backupId} was deleted locally but its account registration could not be removed`,
        error
      )
    }
  }

  private backupStore(): BackupManager {
    if (this.backupManager) return this.backupManager
    const rootDir = this.backupsDir
    const createStore = this.createBackupStore
    if (rootDir === null || createStore === null) {
      // Defensive: the backup gate rejects every surface before this point in a pristine build.
      throw new Error('Backups are not available in this build')
    }
    const vault = this.vault()
    this.backupManager = createStore(rootDir, vault, {
      ...(this.now ? { now: this.now } : {}),
      ...(this.generateId ? { generateId: this.generateId } : {})
    })
    return this.backupManager
  }

  /**
   * Datasets the exporter should read: the explicit selection or the registry's backup defaults.
   *
   * The default selection is narrowed by `exporter.supports()` when the exporter provides it, so a
   * default backup only asks for datasets this build can actually produce. An explicit selection is
   * passed through untouched: asking for a dataset that cannot be exported is a caller error.
   */
  private selectedDatasetIds(options: CreateBackupOptions): DatasetId[] {
    if (options.datasetIds !== undefined) return [...options.datasetIds]
    const defaults = DATASETS.filter((dataset) => dataset.backupByDefault).map(
      (dataset) => dataset.id
    )
    const supports = this.exporter.supports?.bind(this.exporter)
    if (!supports) return defaults
    return defaults.filter((dataset) => supports(dataset))
  }
}
