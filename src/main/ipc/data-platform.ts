/**
 * Data-platform IPC (core, both editions).
 *
 * The renderer gets a small typed surface over the vault, the backup store and the sync status /
 * scope switches. This module is the **composition root**: it resolves the profile paths, adapts
 * the app settings store to the scope port and the database to the sync-status port, then delegates
 * every operation to the Electron-free `DataPlatformService`.
 *
 * Edition independence: nothing here touches the `@cloud` seam, so a pristine build gets the same
 * local vault/backup/sync-status surface with no Lattice code in the bundle.
 *
 * Conventions:
 * - every request is validated with a small predicate before it reaches the service;
 * - a handler never lets a raw exception cross the IPC boundary — all channels resolve to the
 *   `{ ok, data } | { ok: false, code, message }` union from `shared/data-platform/api.ts`.
 */
import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import logger from 'electron-log'
import {
  DATA_PLATFORM_IPC,
  type BackupCreateResultDto,
  type DataPlatformFailure,
  type DataPlatformResult,
  type EnrollPrfRequest,
  type ProfileVaultStatusDto,
  type RestoreVaultFromAccountRequest,
  type SetSyncScopeRequest,
  type SyncOutboxMaintenanceDto,
  type VaultUnlockFactor
} from '../../shared/data-platform/api.ts'
import { DATASET_IDS, isDatasetId, type DatasetId } from '../../shared/data-platform/datasets.ts'
import { settingsStore } from '../context.ts'
import { createSettingsAppStorePort } from '../data-platform/app/settings-sync.ts'
import { getOrm, getOrmIfReady, runMigrations } from '../database/orm.ts'
import { createDatabase } from '../database/loading.ts'
import {
  getDatabaseInstanceWhenAvailable,
  getDatabaseRef,
  isDatabaseReady,
  setDatabaseInstance
} from '../database/instance.ts'
import {
  clearDatabaseEncryptionKey,
  installDatabaseEncryptionKey
} from '../database/encryption-key.ts'
import { applyWorkspaceSettings } from '../database/workspace-settings.ts'
import { DatasetApplierRegistry } from '../data-platform/adapters/local/appliers/registry.ts'
import { LibrariesApplier } from '../data-platform/adapters/local/appliers/libraries.ts'
import { LibraryEntriesApplier } from '../data-platform/adapters/local/appliers/library-entries.ts'
import { DocumentsApplier } from '../data-platform/adapters/local/appliers/documents.ts'
import { ImagesApplier } from '../data-platform/adapters/local/appliers/images.ts'
import { MessagesApplier } from '../data-platform/adapters/local/appliers/messages.ts'
import { PluginsStateApplier } from '../data-platform/adapters/local/appliers/plugins-state.ts'
import { ScheduleRunsApplier } from '../data-platform/adapters/local/appliers/schedule-runs.ts'
import { SchedulesApplier } from '../data-platform/adapters/local/appliers/schedules.ts'
import { SettingsApplier } from '../data-platform/adapters/local/appliers/settings.ts'
import { TodoApplier } from '../data-platform/adapters/local/appliers/todos.ts'
import { TodoDependenciesApplier } from '../data-platform/adapters/local/appliers/todo-dependencies.ts'
import { TopicsApplier } from '../data-platform/adapters/local/appliers/topics.ts'
import { UsageApplier } from '../data-platform/adapters/local/appliers/usage.ts'
import { createPgliteSyncedEntityStore } from '../data-platform/adapters/local/synced-entities.ts'
import type { ChangeLogDb } from '../data-platform/adapters/local/change-log.ts'
import { getSyncStatus } from '../data-platform/adapters/local/sync-status.ts'
import { changeRecorder, getDataPlatformDeviceId } from '../data-platform/live.ts'
import { flushPluginStateEffects } from './plugin-state.ts'
import {
  DATA_PLATFORM_MAX_CONFLICT_ATTEMPTS,
  DATA_PLATFORM_SYNC_STATE_ID,
  DataPlatformService,
  NO_SYNC_RUNTIME_STATUS,
  isPlainRecord,
  normalizeSyncScope,
  type BackupAccountTransportProvider,
  type DataPlatformLogPort,
  type EntityForgetTransportProvider,
  type OutboxMaintenanceStatusProvider,
  type SyncRuntimeStatus,
  type SyncRuntimeStatusProvider,
  type SyncScopeStore,
  type SyncStatusCounters,
  type VaultEscrowTransportProvider
} from '../data-platform/ipc/service.ts'
import {
  getOutboxMaintenanceState,
  isOutboxMaintenanceRunning,
  startOutboxMaintenance,
  type OutboxMaintenanceLogger
} from '../data-platform/app/outbox-maintenance-job.ts'
import { backupSeam, type BackupMaintenanceReadiness } from '@backup'
import { getVaultService } from '../data-platform/vault/runtime.ts'
import {
  getProfileVaultStatus,
  openProfileAfterUnlock
} from '../data-platform/vault/profile-vault-runtime.ts'
import { resumeStartupAfterVaultUnlock } from '../windows/startup.ts'

/** `settings.json` section that holds the Data Platform preferences (RFC §7). */
const SETTINGS_SECTION = 'dataPlatform'
const SYNC_SECTION = 'sync'
const SCOPE_KEY = 'scope'

// ---------------------------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------------------------

/**
 * Scope switches stored as `settings.json` → `dataPlatform.sync.scope`.
 *
 * The value is read untrusted (the service normalises it against the registry) and written as a
 * full replacement, preserving any other `dataPlatform.sync` keys a later feature may add.
 */
const settingsScopeStore: SyncScopeStore = {
  readScope(): unknown {
    const dataPlatform = settingsStore.get(SETTINGS_SECTION) as unknown
    if (!isPlainRecord(dataPlatform)) return undefined
    const sync = dataPlatform[SYNC_SECTION]
    if (!isPlainRecord(sync)) return undefined
    return sync[SCOPE_KEY]
  },
  writeScope(scope): void {
    const dataPlatformValue = settingsStore.get(SETTINGS_SECTION) as unknown
    const dataPlatform = isPlainRecord(dataPlatformValue) ? dataPlatformValue : {}
    const syncValue = dataPlatform[SYNC_SECTION]
    const sync = isPlainRecord(syncValue) ? syncValue : {}
    settingsStore.set(SETTINGS_SECTION, {
      ...dataPlatform,
      [SYNC_SECTION]: { ...sync, [SCOPE_KEY]: scope }
    })
  }
}

/**
 * Database-backed sync counters for the IPC surface: the outbox summary and stalled counts from
 * `getSyncStatus()`, scoped to the datasets the user enabled.
 *
 * The live scheduler / data-API halves are added by `DataPlatformService.syncStatus()` from the
 * injected runtime-status provider, so this reader stays a plain database query.
 */
async function readSyncStatus(): Promise<SyncStatusCounters> {
  if (!isDatabaseReady()) {
    // The status page polls this channel: while the profile is locked/starting there is simply
    // nothing to read, so answer with empty counters instead of raising into the IPC error log.
    logger.debug('[DataPlatform] Sync status skipped: the local profile is unavailable')
    return {
      cursor: 0,
      deviceSeq: 0,
      pending: 0,
      inflight: 0,
      acked: 0,
      stalled: 0,
      stalledTooLarge: 0,
      datasets: []
    }
  }
  const scope = normalizeSyncScope(settingsScopeStore.readScope())
  const enabled: DatasetId[] = DATASET_IDS.filter((id) => scope[id])
  const db = await getOrm()
  return getSyncStatus(
    db,
    DATA_PLATFORM_SYNC_STATE_ID,
    enabled,
    DATA_PLATFORM_MAX_CONFLICT_ATTEMPTS
  )
}

/**
 * Live sync-runtime status source, registered by the connected composition.
 *
 * `src/main/cloud/data-platform-sync.ts` registers its scheduler / data-API state through
 * {@link setSyncRuntimeStatusProvider}; a pristine build never does, so {@link readSyncRuntimeStatus}
 * reports both halves as `null`. The provider is read lazily (not captured at service creation):
 * sign-in happens after the IPC service may already have been built.
 */
let syncRuntimeStatusProvider: SyncRuntimeStatusProvider | null = null

/**
 * Registers (or with `null` clears) the live sync-runtime status source for `syncStatus()`.
 *
 * Exported for the connected cloud composition only; the data-platform service itself stays
 * edition-independent through the injected provider port.
 */
export function setSyncRuntimeStatusProvider(provider: SyncRuntimeStatusProvider | null): void {
  syncRuntimeStatusProvider = provider
}

/** Current runtime status, or the pristine null halves when no connected loop is installed. */
function readSyncRuntimeStatus(): SyncRuntimeStatus {
  const provider = syncRuntimeStatusProvider
  if (provider === null) return NO_SYNC_RUNTIME_STATUS
  try {
    return provider.read()
  } catch (error) {
    // The status page must never fail because the live probe did; report "no runtime" instead.
    logger.warn('[DataPlatform] Failed to read the live sync runtime status:', error)
    return NO_SYNC_RUNTIME_STATUS
  }
}

/**
 * Connected transport for the per-entity forget purge, registered by the connected composition.
 *
 * Same lazy-provider pattern as the runtime status above: the transport only exists while a sync
 * loop is running, and the provider re-checks signed-in / unlocked state on every call. A pristine
 * build never registers one, so a forget succeeds locally and reports `pending: true`.
 */
let entityForgetTransportProvider: EntityForgetTransportProvider | null = null

/**
 * Registers (or with `null` clears) the connected transport used to purge a forgotten entity from
 * the account. Exported for the connected cloud composition only.
 */
export function setEntityForgetTransportProvider(
  provider: EntityForgetTransportProvider | null
): void {
  entityForgetTransportProvider = provider
}

/** Current forget transport, or `null` when the local removal must stay pending. */
function readEntityForgetTransport(): ReturnType<EntityForgetTransportProvider['read']> {
  const provider = entityForgetTransportProvider
  if (provider === null) return null
  try {
    return provider.read()
  } catch (error) {
    logger.warn('[DataPlatform] Failed to read the forget transport:', error)
    return null
  }
}

/**
 * Connected transport for account-side vault key escrow, registered by the connected composition.
 *
 * Same lazy-provider pattern as the forget transport: the provider builds the Lattice transport on
 * first use and returns `null` while signed out. A pristine build never registers one, so both
 * escrow channels report `unsupported`.
 */
let vaultEscrowTransportProvider: VaultEscrowTransportProvider | null = null

/**
 * Registers (or with `null` clears) the connected transport used by the vault key escrow channels.
 * Exported for the connected cloud composition only.
 */
export function setVaultEscrowTransportProvider(
  provider: VaultEscrowTransportProvider | null
): void {
  vaultEscrowTransportProvider = provider
}

/**
 * Delegating provider the service reads on every escrow call, so the transport can be registered
 * before or after the service is created (sign-in happens after startup).
 */
const vaultEscrowTransportPort: VaultEscrowTransportProvider = {
  async get() {
    const provider = vaultEscrowTransportProvider
    if (provider === null) return null
    return await provider.get()
  }
}

/**
 * Connected transport for account-side backup registration, registered by the connected composition.
 *
 * Same lazy-provider pattern as the escrow transport above: the provider resolves a signed-in
 * account transport on every call and returns `null` while signed out. A pristine build never
 * registers one, so every backup reports `registeredToAccount: null` and no account call is made.
 */
let backupAccountTransportProvider: BackupAccountTransportProvider | null = null

/**
 * Registers (or with `null` clears) the connected transport used for backup registration.
 * Exported for the connected cloud composition only.
 */
export function setBackupAccountTransportProvider(
  provider: BackupAccountTransportProvider | null
): void {
  backupAccountTransportProvider = provider
}

/** Delegating provider read on every catalog refresh (the account can sign in after startup). */
const backupAccountTransportPort: BackupAccountTransportProvider = {
  async get() {
    const provider = backupAccountTransportProvider
    if (provider === null) return null
    return await provider.get()
  }
}

/**
 * `electron-log` adapter for the edition-neutral best-effort backup registration diagnostics.
 *
 * Registration failures are expected while offline, so they are reported at `info` (not `warn`);
 * the service stays free of `electron-log` imports.
 */
const dataPlatformLog: DataPlatformLogPort = {
  info(message: string, error?: unknown): void {
    if (error === undefined) logger.info(message)
    else logger.info(message, error)
  },
  debug(message: string, error?: unknown): void {
    if (error === undefined) logger.debug(message)
    else logger.debug(message, error)
  }
}

/**
 * Readiness predicate for the backup maintenance loop.
 *
 * The loop reads and writes the vault-encrypted backup store, so it must only run on a usable
 * profile: the database is open and the vault is unlocked (an uninitialized vault counts as locked,
 * exactly like the backup IPC surface). A profile that does not satisfy this is a **paused** state,
 * not a failure — the startup/profile-switch path may call `backupSeam.startMaintenance()`
 * unconditionally, and the job answers with a pause reason instead of logging a failed cycle. The
 * vault unlock / vault creation paths call the same start function again once this is true.
 */
function readBackupMaintenanceReadiness(): BackupMaintenanceReadiness {
  const vault = getDataPlatformService().status()
  if (!vault.ok || vault.data.state !== 'unlocked') {
    return { ready: false, reason: 'vault-locked' }
  }
  if (!isDatabaseReady()) {
    return { ready: false, reason: 'database-not-ready' }
  }
  return { ready: true, reason: null }
}

// The backup maintenance port lives in the connected-only `@backup` seam
// (`src/main/backup/connected.ts`); a pristine build has no such port.

/** `electron-log` adapter for the edition-neutral outbox maintenance job. */
const outboxMaintenanceLogger: OutboxMaintenanceLogger = {
  info(message: string): void {
    logger.info(message)
  },
  warn(message: string, error?: unknown): void {
    // Pass the error object through as an argument (never interpolate it) so electron-log keeps the
    // stack and the message stays English-only.
    if (error === undefined) logger.warn(message)
    else logger.warn(message, error)
  },
  error(message: string, error?: unknown): void {
    if (error === undefined) logger.error(message)
    else logger.error(message, error)
  }
}

/**
 * Resolves the database the outbox maintenance job should work on, or `null` while it is unavailable.
 *
 * The job must never run against a closed/absent database (startup gate, profile switch), so an
 * unavailable profile is a quiet skip inside the job instead of an error; the next tick retries.
 */
async function resolveOutboxMaintenanceDb(): Promise<ChangeLogDb | null> {
  if (!isDatabaseReady()) return null
  try {
    return await getOrmIfReady()
  } catch (error) {
    logger.warn('[DataPlatform] Outbox maintenance could not open the local database:', error)
    return null
  }
}

/**
 * Runtime port the service uses to expose the local outbox maintenance status. The job owns the
 * timers and the singleton (`app/outbox-maintenance-job.ts`), so this port only maps its snapshot to
 * the wire DTO (the job state has exactly the DTO's fields; the mapping keeps the two decoupled).
 */
const outboxMaintenanceStatus: OutboxMaintenanceStatusProvider = {
  read(): SyncOutboxMaintenanceDto | null {
    const state = getOutboxMaintenanceState()
    if (state === null) return null
    return {
      lastRunAt: state.lastRunAt,
      nextRunAt: state.nextRunAt,
      lastCompacted: state.lastCompacted,
      lastPruned: state.lastPruned,
      lastError: state.lastError
    }
  }
}

/**
 * Arms the outbox maintenance loop once the local database is open.
 *
 * The outbox is plaintext local data that exists in both editions, so this is deliberately **not**
 * tied to the vault lifecycle (unlike the encrypted backup loop) and not tied to the account
 * connection: a pristine build simply finds an empty outbox and every pass is a harmless no-op.
 * Waiting for `getDatabaseInstanceWhenAvailable()` is what makes this "after database init" without
 * owning any startup ordering here; a sealed profile arms it once its unlock opens the database.
 */
function armOutboxMaintenanceWhenDatabaseReady(): void {
  if (isOutboxMaintenanceRunning()) return
  void getDatabaseInstanceWhenAvailable()
    .then(() => {
      startOutboxMaintenance({
        resolveDb: resolveOutboxMaintenanceDb,
        logger: outboxMaintenanceLogger
      })
    })
    .catch((error: unknown) => {
      // A maintenance loop that cannot be constructed must never break app startup.
      logger.warn('[DataPlatform] Failed to start the outbox maintenance job:', error)
    })
}

let dataPlatformService: DataPlatformService | null = null

/**
 * Builds the profile-level service with the real PGlite-backed backup adapters.
 *
 * This is the composition root: the vault/backup paths come from Electron's `userData`, the sync
 * scope from `settings.json`, and the exporter/importer from `getOrm()`. The importer reuses the
 * same dataset applier registry the sync engine uses for remote changes, so restore and sync write
 * through one code path.
 *
 * The vault is the process-wide instance from `vault/runtime.ts`, not a freshly constructed one:
 * the cloud sync wiring wraps the transport with the same instance, so there is exactly one
 * unlocked key in the process (unlocking here is what allows syncing, and vice versa).
 */
export function createDataPlatformService(): DataPlatformService {
  const userDataDir = app.getPath('userData')
  const appliers = new DatasetApplierRegistry()
    .register('notes.documents', new DocumentsApplier())
    .register('notes.libraries', new LibrariesApplier())
    .register('notes.library-entries', new LibraryEntriesApplier())
    .register('notes.images', new ImagesApplier())
    .register('notes.todos', new TodoApplier())
    // Task-plan edges are a set of (task, prerequisite) members; a missing todo defers the edge.
    .register('notes.todo-dependencies', new TodoDependenciesApplier())
    .register('assistant.topics', new TopicsApplier())
    .register('assistant.messages', new MessagesApplier())
    // Usage rows are append-only per assistant reply: they defer until the topic and reply exist.
    .register('assistant.usage', new UsageApplier())
    // Scheduled tasks reference a session/workspace by portable identity; runs are append-only
    // history rows keyed to a schedule and defer until the schedule exists locally.
    .register('assistant.schedules', new SchedulesApplier())
    .register('assistant.schedule-runs', new ScheduleRunsApplier())
    // Plugin data is opaque: the applier writes the local store of record only, and the effect runner
    // (`ipc/plugin-state.ts`) delivers rows to the plugin outside the transaction.
    .register('plugins.state', new PluginsStateApplier())
    .register('settings.app', new SettingsApplier(createSettingsAppStorePort(settingsStore)))

  /**
   * Backup wiring exists only in the connected edition.
   *
   * `@backup` resolves to the connected seam (store, PGlite adapters, maintenance port) or to the
   * pristine stub, which returns `null`. A pristine service is therefore constructed without any
   * backup dependency and answers `unsupported` on that surface; the implementation modules are not
   * part of its bundle.
   */
  const backupParts = backupSeam.createParts({
    getOrm,
    changeRecorder,
    appliers,
    afterImport: flushPluginStateEffects
  })
  const backupOptions = backupParts
    ? {
        backupsDir: join(userDataDir, 'backups'),
        createBackupStore: backupParts.createStore,
        exporter: backupParts.exporter,
        importer: backupParts.importer,
        backupMaintenance: backupParts.maintenancePort
      }
    : {}

  return new DataPlatformService({
    vaultDir: join(userDataDir, 'vault'),
    vaultService: getVaultService(userDataDir),
    scopeStore: settingsScopeStore,
    // "Remove one synced item": the same applier registry and recorder the sync engine uses, so the
    // local removal is exactly the mapper delete path plus the forgotten tombstone.
    syncedEntities: createPgliteSyncedEntityStore({
      getDb: getOrm,
      appliers,
      recorder: changeRecorder
    }),
    syncStatusReader: { read: readSyncStatus },
    // Delegating provider: the connected composition may register its live status before or after
    // this service is created (sign-in happens later), and a pristine build leaves it null.
    syncRuntimeStatus: { read: readSyncRuntimeStatus },
    // Local housekeeping state: both editions arm the job after the database opens.
    outboxMaintenanceStatus,
    entityForgetTransport: { read: readEntityForgetTransport },
    // Account-side vault key escrow: the connected composition registers the transport; a pristine
    // build leaves it null and both channels answer `unsupported`.
    vaultEscrowTransport: vaultEscrowTransportPort,
    // Account-side backup registration: metadata only (counts/sizes/dataset ids). A pristine build
    // has no backup surface at all, so the provider stays null.
    backupAccountTransport: backupAccountTransportPort,
    deviceId: getDataPlatformDeviceId,
    log: dataPlatformLog,
    // The maintenance loop itself is started/stopped by the vault lifecycle below; the service only
    // reads its state and triggers a manual cycle.
    ...backupOptions
  })
}

/**
 * The profile-level service (lazily created; its vault and backup store are created on first use).
 *
 * Exported so a future sync-engine wiring receives the same instance instead of building a second
 * vault.
 */
export function getDataPlatformService(): DataPlatformService {
  if (dataPlatformService) return dataPlatformService
  dataPlatformService = createDataPlatformService()
  return dataPlatformService
}

// ---------------------------------------------------------------------------------------------
// Request predicates
// ---------------------------------------------------------------------------------------------

type DataPlatformHandler<T> = (
  request?: unknown
) => DataPlatformResult<T> | Promise<DataPlatformResult<T>>

function invalidArgument(message: string): DataPlatformFailure {
  return { ok: false, code: 'invalid-argument', message }
}

function internalFailure(): DataPlatformFailure {
  return { ok: false, code: 'internal', message: 'The data platform request failed' }
}

function parseUnlockFactor(value: unknown): VaultUnlockFactor | null {
  if (!isPlainRecord(value)) return null
  const kind = value['kind']
  if (kind === 'passphrase') {
    const passphrase = value['passphrase']
    if (typeof passphrase !== 'string' || passphrase.length === 0) return null
    return { kind, passphrase }
  }
  if (kind === 'recovery-code') {
    const code = value['code']
    if (typeof code !== 'string' || code.length === 0) return null
    return { kind, code }
  }
  if (kind === 'webauthn-prf') {
    const credentialId = value['credentialId']
    const prfOutput = value['prfOutput']
    if (typeof credentialId !== 'string' || credentialId.length === 0) return null
    if (typeof prfOutput !== 'string' || prfOutput.length === 0) return null
    return { kind, credentialId, prfOutput }
  }
  return null
}

function parseEnrollPrfRequest(request: unknown): EnrollPrfRequest | null {
  if (!isPlainRecord(request)) return null
  const credentialId = request['credentialId']
  const prfOutput = request['prfOutput']
  if (typeof credentialId !== 'string' || credentialId.length === 0) return null
  // The exact 32-byte check belongs to the vault core (it decodes base64/base64url); the IPC layer
  // only rejects a request that is not shaped like an enrollment at all.
  if (typeof prfOutput !== 'string' || prfOutput.length === 0) return null
  return { credentialId, prfOutput }
}

/** Validates a vault key escrow restore request; the service validates the lengths again. */
function parseRestoreVaultFromAccountRequest(
  request: unknown
): RestoreVaultFromAccountRequest | null {
  if (!isPlainRecord(request)) return null
  const accountPassword = request['accountPassword']
  const newPassphrase = request['newPassphrase']
  if (typeof accountPassword !== 'string' || accountPassword.length === 0) return null
  if (typeof newPassphrase !== 'string' || newPassphrase.length === 0) return null
  return { accountPassword, newPassphrase }
}

function parseBackupId(request: unknown): string | null {
  if (!isPlainRecord(request)) return null
  const id = request['id']
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null
  return id
}

function parseCreateRequest(
  request: unknown
): { ok: true; datasetIds?: DatasetId[] } | { ok: false; message: string } {
  if (request === undefined || request === null) return { ok: true }
  if (!isPlainRecord(request)) {
    return { ok: false, message: 'The backup create request must be an object' }
  }
  const value = request['datasetIds']
  if (value === undefined) return { ok: true }
  if (!Array.isArray(value)) {
    return { ok: false, message: 'datasetIds must be an array of registry dataset ids' }
  }
  const datasetIds: DatasetId[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || !isDatasetId(entry)) {
      return { ok: false, message: `Unknown dataset id: ${String(entry)}` }
    }
    if (datasetIds.includes(entry)) {
      return { ok: false, message: `Duplicate dataset id: ${entry}` }
    }
    datasetIds.push(entry)
  }
  return { ok: true, datasetIds }
}

function parsePinRequest(request: unknown): { id: string; pinned: boolean } | null {
  if (!isPlainRecord(request)) return null
  const id = request['id']
  const pinned = request['pinned']
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null
  if (typeof pinned !== 'boolean') return null
  return { id, pinned }
}

function parseScopeRequest(request: unknown): SetSyncScopeRequest | null {
  if (!isPlainRecord(request)) return null
  const scope = request['scope']
  if (!isPlainRecord(scope)) return null
  return { scope: scope as SetSyncScopeRequest['scope'] }
}

/** Validates the dataset of the synced-entity picker; support is decided by the service. */
function parseEntityListRequest(request: unknown): { dataset: DatasetId } | null {
  if (!isPlainRecord(request)) return null
  const dataset = request['dataset']
  if (typeof dataset !== 'string' || !isDatasetId(dataset)) return null
  return { dataset }
}

/** Validates a forget request; the service additionally checks that the sync id is a UUID. */
function parseForgetEntityRequest(
  request: unknown
): { dataset: DatasetId; entityId: string } | null {
  if (!isPlainRecord(request)) return null
  const dataset = request['dataset']
  const entityId = request['entityId']
  if (typeof dataset !== 'string' || !isDatasetId(dataset)) return null
  if (typeof entityId !== 'string' || entityId.length === 0 || entityId.length > 64) return null
  return { dataset, entityId }
}

// ---------------------------------------------------------------------------------------------
// Encrypted-at-rest database activation
// ---------------------------------------------------------------------------------------------

/**
 * Installs the database snapshot key and moves the currently open legacy database onto the
 * encrypted-at-rest store.
 *
 * Creating a vault is the only moment the master key becomes available while an already-running
 * legacy database is open, and from that moment the requirement is "with a vault initialized, the
 * database is always ciphertext on disk". Switching layouts needs one close/migrate/reopen cycle:
 * the nodefs cluster must not be open while it is dumped and renamed. It is bounded and only runs
 * for the explicit "create vault" action.
 */
async function activateEncryptedDatabaseAfterVaultCreation(): Promise<void> {
  const existing = getDatabaseRef()
  if (existing?.isInitialized()) {
    await existing.close()
    setDatabaseInstance(null)
  }
  // The first open also performs the crash-safe legacy→encrypted migration; recovery runs at the
  // start of every open, so one retry handles a transient failure without losing the vault.
  const database = await createDatabase().catch(async (firstError: unknown) => {
    logger.warn(
      '[DataPlatform] Opening the encrypted database after vault creation failed; retrying:',
      firstError
    )
    return createDatabase()
  })
  try {
    await runMigrations(database.getDatabase())
    await applyWorkspaceSettings(database.getDatabase())
    // Make the migrated schema durable on encrypted disk before reporting the vault as ready.
    await database.flushSnapshot()
  } catch (error) {
    await database.close().catch((closeError: unknown) => {
      logger.warn('[DataPlatform] Failed to close the half-migrated database:', closeError)
    })
    throw error
  }
  setDatabaseInstance(database)
  logger.info(
    '[DataPlatform] Database switched to encrypted-at-rest storage after the vault was initialized'
  )
}

// ---------------------------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------------------------

/**
 * Registers one channel. The handler itself returns a result union; this wrapper exists so an
 * unexpected throw (a bug, not a modelled failure) still resolves to a typed failure instead of
 * surfacing an Electron "Error invoking remote method" string to the renderer.
 */
function register<T>(channel: string, handler: DataPlatformHandler<T>): void {
  ipcMain.handle(channel, async (_event, request: unknown) => {
    try {
      return await handler(request)
    } catch (error) {
      logger.error(`[DataPlatform] ${channel} failed:`, error)
      return internalFailure()
    }
  })
}

/**
 * Post-creation setup shared by "create a new vault" and "restore the vault from the account": the
 * vault is unlocked and holds the master key, so the database snapshot key can be derived and the
 * running legacy database moved to encrypted-at-rest storage.
 *
 * A migration failure is logged instead of failing the vault operation — the vault exists, the
 * legacy cluster is kept and the next unlock retries. Starting the maintenance loop is not awaited:
 * the caller must not wait for the startup verify/retention/GC cycle.
 */
async function activateProfileAfterVaultCreation(): Promise<void> {
  try {
    installDatabaseEncryptionKey(getVaultService(app.getPath('userData')))
    await activateEncryptedDatabaseAfterVaultCreation()
  } catch (error) {
    logger.error(
      '[DataPlatform] The vault was created but the database could not be switched to encrypted storage yet; the legacy cluster is kept and the migration retries on the next unlock:',
      error
    )
    // Keep the app usable for this session: the failed migration left the legacy cluster in place
    // (or a verified encrypted store that could not be opened). Reopen whichever layout is still
    // available; the next unlock/start retries the migration.
    clearDatabaseEncryptionKey()
    try {
      setDatabaseInstance(await createDatabase())
      logger.warn(
        '[DataPlatform] Fell back to the previous database layout for this session after the failed migration'
      )
    } catch (fallbackError) {
      logger.error(
        '[DataPlatform] No database layout could be reopened after the failed migration:',
        fallbackError
      )
    }
  }
  void backupSeam.startMaintenance()
}

/** Registers the data-platform channels (called from `registerCoreIpc()` in both editions). */
export function registerDataPlatformIpc(): void {
  // The maintenance job exists only in the connected edition; a pristine build wires nothing, so
  // the backup lifecycle hooks are all no-ops there.
  if (backupSeam.available) {
    // The job needs the same store instance (and vault encryption) the backup channels use, plus
    // the "profile usable" gate: a locked/uninitialized vault pauses the loop instead of running a
    // startup cycle that would fail on the first store read.
    backupSeam.setMaintenanceProviders({
      getStore: () => getDataPlatformService().getBackupStore(),
      isReady: readBackupMaintenanceReadiness
    })
  }

  // The outbox is plaintext local data and is not vault-gated: arm its housekeeping loop once the
  // database is open (both editions; a pristine build finds an empty outbox).
  armOutboxMaintenanceWhenDatabaseReady()

  register(DATA_PLATFORM_IPC.vaultStatus, () => getDataPlatformService().status())

  register(DATA_PLATFORM_IPC.vaultInitialize, async (request) => {
    if (!isPlainRecord(request)) return invalidArgument('A passphrase is required')
    const passphrase = request['passphrase']
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      return invalidArgument('A non-empty passphrase is required')
    }
    const result = await getDataPlatformService().initializeVault(passphrase)
    if (result.ok) await activateProfileAfterVaultCreation()
    return result
  })

  register(DATA_PLATFORM_IPC.vaultEscrowStatus, () =>
    getDataPlatformService().getVaultEscrowStatus()
  )

  register(DATA_PLATFORM_IPC.vaultRestoreFromAccount, async (request) => {
    const parsed = parseRestoreVaultFromAccountRequest(request)
    if (!parsed) {
      return invalidArgument('An account password and a new local passphrase are required')
    }
    const result = await getDataPlatformService().restoreVaultFromAccount(parsed)
    // The adopted vault is unlocked and holds the account's master key: run the same encrypted
    // database setup as a normal creation, so the restored machine encrypts at rest immediately.
    if (result.ok) await activateProfileAfterVaultCreation()
    return result
  })

  register(DATA_PLATFORM_IPC.vaultUnlock, async (request) => {
    if (!isPlainRecord(request)) return invalidArgument('An unlock factor is required')
    const factor = parseUnlockFactor(request['factor'])
    if (!factor) return invalidArgument('The unlock factor is malformed or unsupported')
    const result = await getDataPlatformService().unlockVault(factor)
    if (!result.ok) return result
    // Derive the database snapshot key while the master key is available. This must happen before
    // the database is opened: the encrypted store authenticates with it, and a locked vault is what
    // gates startup (see `isProfileSealedOnDisk`). The key stays in memory across a later lock so
    // the open database keeps taking snapshots while AI/scheduled work continues.
    try {
      installDatabaseEncryptionKey(getVaultService(app.getPath('userData')))
    } catch (error) {
      logger.error('[DataPlatform] Failed to derive the database snapshot key:', error)
      await backupSeam.stopMaintenance().catch(() => undefined)
      getDataPlatformService().lockVault()
      return {
        ok: false,
        code: 'io-error',
        message: 'The vault unlocked but the database key could not be derived'
      } satisfies DataPlatformFailure
    }
    // The master key is available again: open the encrypted database if it is not open yet (the
    // startup vault gate is the main case). A runtime lock/unlock keeps the database open, so this
    // is a no-op there.
    const opened = await openProfileAfterUnlock()
    if (!opened.ok) {
      logger.error(
        '[DataPlatform] The vault unlocked but the profile could not be opened:',
        opened.reason
      )
      try {
        // Roll the key state back: a running maintenance loop would otherwise keep reading backup
        // chunks with a vault that is about to report `locked`.
        await backupSeam.stopMaintenance()
        getDataPlatformService().lockVault()
      } catch (error) {
        logger.warn(
          '[DataPlatform] Failed to re-lock the vault after a profile open failure:',
          error
        )
      }
      return {
        ok: false,
        code: 'io-error',
        message: opened.reason ?? 'The sealed profile could not be opened'
      } satisfies DataPlatformFailure
    }
    // Resumes the startup flow when this unlock satisfied the startup vault gate.
    resumeStartupAfterVaultUnlock()
    // Both unlock entry points (the startup splash gate and the Vault page) converge here. Starting
    // is fire-and-forget: the unlock response must not wait for the startup maintenance cycle, and
    // the job's state is observable immediately (it reports `running: true` while that cycle runs).
    void backupSeam.startMaintenance()
    return result
  })

  register(DATA_PLATFORM_IPC.vaultEnrollPrf, (request) => {
    const parsed = parseEnrollPrfRequest(request)
    if (!parsed) return invalidArgument('A WebAuthn PRF enrollment request is required')
    return getDataPlatformService().enrollPrf(parsed)
  })

  // Locking the vault only drops the in-memory master key; it does NOT seal the profile. Sealing
  // closes the database and the UI has no vault-unlock gate outside startup, so wiring it here
  // would leave navigation broken until the user returns to the Vault page. The profile is sealed
  // by the lock screen / quit lifecycle instead (see `profile-vault-runtime.ts`).
  register(DATA_PLATFORM_IPC.vaultLock, async () => {
    // Stop the background loop before dropping the key: its cycle reads chunks through the vault
    // and must never observe a half-locked vault. `stop` waits for an in-flight cycle to finish.
    await backupSeam.stopMaintenance()
    return getDataPlatformService().lockVault()
  })

  register(DATA_PLATFORM_IPC.vaultProfileStatus, () => {
    const status = getProfileVaultStatus()
    return {
      ok: true,
      data: { mode: status.mode, lastError: status.lastError } satisfies ProfileVaultStatusDto
    } satisfies DataPlatformResult<ProfileVaultStatusDto>
  })

  // Backup channels exist only in the connected edition: a pristine build has no backup store, so
  // it registers no catalog, restore, delete, pin, usage or maintenance channel.
  if (backupSeam.available) {
    register(DATA_PLATFORM_IPC.backupList, () => getDataPlatformService().listBackups())

    // The service returns the manifest summary; the channel contract wraps it as
    // `BackupCreateResultDto` (`{ backup }`). Keeping the wrapper here means the renderer reads the
    // exact shape declared by the shared API instead of guessing at the service's internal type.
    register<BackupCreateResultDto>(DATA_PLATFORM_IPC.backupCreate, async (request) => {
      const parsed = parseCreateRequest(request)
      if (!parsed.ok) return invalidArgument(parsed.message)
      const created = await getDataPlatformService().createBackup(undefined, {
        datasetIds: parsed.datasetIds
      })
      if (!created.ok) return created
      return { ok: true, data: { backup: created.data } }
    })

    register(DATA_PLATFORM_IPC.backupRestore, (request) => {
      const id = parseBackupId(request)
      if (!id) return invalidArgument('A backup id is required')
      return getDataPlatformService().restoreBackup(id)
    })

    register(DATA_PLATFORM_IPC.backupDelete, (request) => {
      const id = parseBackupId(request)
      if (!id) return invalidArgument('A backup id is required')
      return getDataPlatformService().deleteBackup(id)
    })

    register(DATA_PLATFORM_IPC.backupPin, (request) => {
      const parsed = parsePinRequest(request)
      if (!parsed) return invalidArgument('A backup id and a boolean pinned flag are required')
      return getDataPlatformService().pinBackup(parsed.id, parsed.pinned)
    })

    register(DATA_PLATFORM_IPC.backupUsage, () => getDataPlatformService().getBackupStoreUsage())

    register(DATA_PLATFORM_IPC.backupBytes, (request) => {
      const id = parseBackupId(request)
      if (!id) return invalidArgument('A backup id is required')
      return getDataPlatformService().backupBytes(id)
    })

    register(DATA_PLATFORM_IPC.backupMaintenanceState, () =>
      getDataPlatformService().getBackupMaintenanceState()
    )

    register(DATA_PLATFORM_IPC.backupMaintenanceRun, () =>
      getDataPlatformService().runBackupMaintenance()
    )
  }

  register(DATA_PLATFORM_IPC.syncStatus, () => getDataPlatformService().syncStatus())

  register(DATA_PLATFORM_IPC.syncScopeGet, () => getDataPlatformService().getScope())

  register(DATA_PLATFORM_IPC.syncScopeSet, (request) => {
    const parsed = parseScopeRequest(request)
    if (!parsed) return invalidArgument('A scope object is required')
    return getDataPlatformService().setScope(parsed.scope)
  })

  register(DATA_PLATFORM_IPC.entityList, (request) => {
    const parsed = parseEntityListRequest(request)
    if (!parsed) return invalidArgument('A registry dataset id is required')
    return getDataPlatformService().listSyncedEntities(parsed)
  })

  register(DATA_PLATFORM_IPC.entityForget, (request) => {
    const parsed = parseForgetEntityRequest(request)
    if (!parsed) return invalidArgument('A registry dataset id and an entity id are required')
    return getDataPlatformService().forgetEntity(parsed)
  })
}
