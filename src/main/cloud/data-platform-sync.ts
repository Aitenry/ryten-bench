/**
 * Connected-only composition of the data-platform sync loop.
 *
 * Imported by `src/main/cloud/connected.ts` (the `@cloud` seam) and by nothing else: this is the
 * only place that joins the edition-independent sync engine to a Lattice account, and the only
 * place that reads the account session for it. A pristine build never traverses this file, so no
 * `/v1/data` wire code reaches that bundle.
 *
 * Lifecycle
 * ---------
 * 1. `installDataPlatformSync()` runs from `installCloud()` and subscribes to login / logout /
 *    identity changes (`onLatticePluginSessionChanged`, which `broadcastLatticeStatus()` emits).
 * 2. On sign-in it asks the server for `/v1/data/capabilities`. A server that does not advertise
 *    the data API (version 0, normally a 404) is reported once and the loop is simply not built —
 *    local features keep working, nothing throws and nothing retries every minute.
 * 3. When supported it builds the PGlite sync store (documents, libraries, placements, images, todos,
 *    assistant topics/messages and settings appliers), the engine (scope from `settings.json` →
 *    `dataPlatform.sync.scope`, shared HLC clock, same state id as the IPC status reader) and the
 *    scheduler, then starts it.
 * 4. Logout / an account switch stops the scheduler and drops the store, because the account data
 *    space (and therefore the PGlite database, its cursor and its outbox) is swapped out; the next
 *    sign-in rebuilds everything against the new database.
 * 5. The same rebuild happens on an in-place **database instance swap**: creating the vault migrates
 *    the running legacy cluster to encrypted-at-rest storage, an account switch reconnects the
 *    profile directory and the startup gate reopens after an unlock. `setDatabaseInstance()` is the
 *    one swap signal (`onDatabaseInstanceChanged`); the loop is stopped cleanly and rebound to the
 *    newly installed instance, so it never keeps querying the closed one (live-test bug: every
 *    cycle failed with `Failed query ... data_sync_state` while the vault was unlocked and the
 *    pending change stayed stuck).
 * 6. Payloads are encrypted end to end: the Lattice transport is wrapped by
 *    `EncryptedCloudTransport`, whose cipher is bound to the same process-wide `VaultService` the
 *    Data Platform IPC/backup surface uses (`getVaultService(userData)`). The server stores only
 *    opaque envelopes plus routing metadata. A locked vault pauses cycles through
 *    `SchedulerSignals.isVaultUnlocked`; if the vault is locked in the middle of a cycle the cipher
 *    raises `vault-locked`, which the scheduler treats as a pause (no backoff) and reports in its
 *    state. The loop keeps running and resumes on the next tick after unlock.
 * 7. A changed per-dataset scope is observed on `settings.json` and forwarded to
 *    `scheduler.onScopeChanged()` (reset progress + immediate resync), so enabling a previously
 *    excluded dataset rebuilds it from a snapshot instead of leaving a cursor hole.
 * 8. Local writes wake the loop: the notes write cores call the edition-neutral local-change hook
 *    after a recorded write commits, and this module registers `scheduler.requestPush()` as that
 *    listener (cleared on stop), so an edit schedules a debounced push instead of waiting a tick.
 * 9. The Data Platform page reads the live scheduler and data-API state from the `syncStatus` DTO;
 *    this module registers the runtime-status provider with the edition-independent IPC layer.
 * 10. Removing one synced item also purges it from the account: while a loop runs and the vault is
 *    unlocked, this module registers the loop's transport as the forget transport, so
 *    `data-platform:entity:forget` can call `DELETE /v1/data/entities/{dataset}/{id}` after the
 *    local tombstone commits. Without it the forget stays local and reports `pending`.
 *
 * Failure model
 * -------------
 * Every failure here is logged once and swallowed: this module must never reject at startup or
 * break the app for a server that has not implemented `/v1/data` yet. A failing sync cycle is the
 * scheduler's responsibility (backoff up to 5 minutes), except for `vault-locked`, which pauses
 * the loop until the user unlocks the vault.
 */
import { app, net } from 'electron'
import logger from 'electron-log'
import { DATASET_IDS, type DatasetId } from '../../shared/data-platform/datasets.ts'
import { LibrariesApplier } from '../data-platform/adapters/local/appliers/libraries.ts'
import { LibraryEntriesApplier } from '../data-platform/adapters/local/appliers/library-entries.ts'
import { DocumentsApplier } from '../data-platform/adapters/local/appliers/documents.ts'
import { ImagesApplier } from '../data-platform/adapters/local/appliers/images.ts'
import { MessagesApplier } from '../data-platform/adapters/local/appliers/messages.ts'
import { PluginsStateApplier } from '../data-platform/adapters/local/appliers/plugins-state.ts'
import { DatasetApplierRegistry } from '../data-platform/adapters/local/appliers/registry.ts'
import { ScheduleRunsApplier } from '../data-platform/adapters/local/appliers/schedule-runs.ts'
import { SchedulesApplier } from '../data-platform/adapters/local/appliers/schedules.ts'
import { SettingsApplier } from '../data-platform/adapters/local/appliers/settings.ts'
import { TodoApplier } from '../data-platform/adapters/local/appliers/todos.ts'
import { TodoDependenciesApplier } from '../data-platform/adapters/local/appliers/todo-dependencies.ts'
import { TopicsApplier } from '../data-platform/adapters/local/appliers/topics.ts'
import { UsageApplier } from '../data-platform/adapters/local/appliers/usage.ts'
import { PgliteSyncStore } from '../data-platform/adapters/local/sync-store.ts'
import { SyncEngine } from '../data-platform/app/sync-engine.ts'
import { createSettingsAppStorePort } from '../data-platform/app/settings-sync.ts'
import {
  SyncScheduler,
  type SchedulerClock,
  type SchedulerSignals
} from '../data-platform/app/sync-scheduler.ts'
import {
  createLatticeDataTransport,
  DATA_API_VERSION
} from '../data-platform/adapters/cloud/lattice-transport.ts'
import { EncryptedCloudTransport } from '../data-platform/adapters/cloud/encrypted-transport.ts'
import { VaultPayloadCipher } from '../data-platform/vault/payload-cipher.ts'
import {
  getAccountKeyConflict,
  hasAccountKeyConflict
} from '../data-platform/vault/account-key-state.ts'
import { getVaultService } from '../data-platform/vault/runtime.ts'
import { SyncLoopRuntime, type SyncLoopHandle } from '../data-platform/app/sync-loop-runtime.ts'
import type { CloudTransport } from '../data-platform/ports/cloud.ts'
import {
  DATA_PLATFORM_MAX_CONFLICT_ATTEMPTS,
  DATA_PLATFORM_SYNC_STATE_ID,
  isPlainRecord,
  normalizeSyncScope,
  type SyncRuntimeStatus
} from '../data-platform/ipc/service.ts'
import { getDataPlatformDeviceId, hlcClock, setLocalChangeListener } from '../data-platform/live.ts'
import {
  getDataPlatformService,
  setEntityForgetTransportProvider,
  setSyncRuntimeStatusProvider
} from '../ipc/data-platform.ts'
import { flushPluginStateEffects } from '../ipc/plugin-state.ts'
import { getLatticeSessionSnapshot } from '../lattice/session.ts'
import { registerDeferredSealWorkProbe } from '../lock/deferred-seal.ts'
import { isLatticeLoggedIn } from '../lattice/client.ts'
import { onLatticePluginSessionChanged, type LatticeSessionView } from '../lattice/plugin-api.ts'
import {
  getDatabaseInstanceWhenAvailable,
  getDatabaseRef,
  onDatabaseInstanceChanged
} from '../database/instance.ts'
import type { Database } from '../database/loading.ts'
import { ormForClient, type Orm } from '../database/orm.ts'
import { isProfileSwitchInProgress } from '../profiles/runtime.ts'
import { settingsStore } from '../context.ts'

/** `settings.json` section that holds the Data Platform preferences (same key as the IPC layer). */
const SETTINGS_SECTION = 'dataPlatform'
const SYNC_SECTION = 'sync'
const SCOPE_KEY = 'scope'

/**
 * Datasets this build can apply from a remote change.
 *
 * The scope provider is narrowed to these: the store's applier registry only knows the datasets
 * with an applier, and pulling a dataset without an applier aborts the cursor transaction (which
 * would make every cycle fail). The user's switches still decide *within* this set; datasets are
 * added here as their appliers land (`notes.todo-dependencies`, harness datasets …).
 */
const SYNCABLE_DATASETS: readonly DatasetId[] = [
  'assistant.messages',
  'assistant.schedules',
  'assistant.schedule-runs',
  'assistant.topics',
  'assistant.usage',
  'notes.documents',
  'notes.images',
  'notes.libraries',
  'notes.library-entries',
  'notes.todos',
  'notes.todo-dependencies',
  'plugins.state',
  'settings.app'
]

const systemClock: SchedulerClock = {
  setTimeout: (callback, ms) => {
    const timer = setTimeout(callback, ms)
    // Never keep the process alive just for a sync tick.
    timer.unref?.()
    return timer
  },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  now: () => Date.now()
}

/** Readiness of the cloud sync loop; exposed for the Data Platform page (wired in a follow-up). */
export interface DataPlatformSyncAvailability {
  /** True while the scheduler exists and pushes/pulls are allowed by the account. */
  readonly enabled: boolean
  /** `/v1/data` contract version the server advertised; 0 when it does not support the API. */
  readonly dataApiVersion: number
  /** Why the loop is not running; `null` while enabled. */
  readonly reason: string | null
}

const NOT_SIGNED_IN = 'Not signed in'

let availability: DataPlatformSyncAvailability = Object.freeze({
  enabled: false,
  dataApiVersion: 0,
  reason: NOT_SIGNED_IN
})
/**
 * Registers the sync loop with the lock screen's deferred seal: the profile must not be sealed
 * (database closed) while a sync cycle is still reading/writing it.
 */
let deferredSealProbeOff: (() => void) | null = null
/** Last unsupported data-API version that was logged, so repeated start attempts stay quiet. */
let lastUnsupportedVersion: number | null = null
let sessionUnsubscribe: (() => void) | null = null
let databaseUnsubscribe: (() => void) | null = null
let settingsUnsubscribe: (() => void) | null = null
let activeUserId: string | null = null
let lastScopeSignature = ''
/**
 * A database swap detached the running loop. Report the rebuild once the loop is back up on the new
 * instance, rather than once per stop/start step.
 */
let databaseReplacementPending = false

/**
 * Binding lifecycle of the loop. The store/engine capture the PGlite instance they were built
 * against, so a swap (vault creation migration, account-switch reconnect, unlock reopen) must
 * rebuild them; `startLoop()` reports the instance it bound to and `rebind()` recreates the loop for
 * the instance installed now.
 */
const loopRuntime = new SyncLoopRuntime({
  open: () => (activeUserId === null ? Promise.resolve(null) : startLoop(activeUserId)),
  currentDatabase: () => getDatabaseRef(),
  isSignedIn: () => isLatticeLoggedIn(),
  onStopped: (reason) => {
    setAvailability(false, availability.dataApiVersion, reason)
    logger.info(`[DataPlatformSync] Sync loop stopped (${reason})`)
  },
  log: (message, error) => logger.warn(message, error)
})

/**
 * Retry for the password-less data-key bootstrap.
 *
 * A restored session can reach this loop before the account's escrow state is reachable (no
 * network, server restart). The loop stays paused with an actionable reason, and this timer proves
 * again once a minute; as soon as a key exists the scheduler is woken so syncing starts without a
 * manual action.
 */
let keyProvisionRetry: ReturnType<typeof setTimeout> | null = null

function scheduleKeyProvisionRetry(userId: string): void {
  if (keyProvisionRetry !== null) return
  keyProvisionRetry = setTimeout(() => {
    keyProvisionRetry = null
    if (!isLatticeLoggedIn() || activeUserId !== userId) return
    void getDataPlatformService()
      .prepareDataKey()
      .then((prepared) => {
        if (!prepared.ok) {
          scheduleKeyProvisionRetry(userId)
          return
        }
        logger.info('[DataPlatformSync] Data key became available; waking the sync loop')
        loopRuntime.scheduler?.requestPush()
      })
      .catch(() => scheduleKeyProvisionRetry(userId))
  }, 60_000)
  keyProvisionRetry.unref?.()
}

function scopeSignature(): string {
  return readEnabledDatasets().join(',')
}

/** The enabled datasets from the Data Platform settings, narrowed to the datasets this build applies. */
function readEnabledDatasets(): DatasetId[] {
  const section = settingsStore.get(SETTINGS_SECTION) as unknown
  const sync = isPlainRecord(section) ? section[SYNC_SECTION] : undefined
  const persisted = isPlainRecord(sync) ? sync[SCOPE_KEY] : undefined
  const scope = normalizeSyncScope(persisted)
  // Registry order keeps the signature stable across settings writes.
  return DATASET_IDS.filter((id) => scope[id] && SYNCABLE_DATASETS.includes(id))
}

function createApplierRegistry(): DatasetApplierRegistry {
  return (
    new DatasetApplierRegistry()
      .register('notes.documents', new DocumentsApplier())
      .register('notes.libraries', new LibrariesApplier())
      .register('notes.library-entries', new LibraryEntriesApplier())
      .register('notes.images', new ImagesApplier())
      .register('notes.todos', new TodoApplier())
      // Task-plan edges are a set of (task, prerequisite) members; a missing todo defers the edge.
      .register('notes.todo-dependencies', new TodoDependenciesApplier())
      // Assistant conversations: topics are LWW metadata rows; messages are append-only entities
      // with content-addressed ids (a message arriving before its topic is deferred until it exists).
      .register('assistant.topics', new TopicsApplier())
      .register('assistant.messages', new MessagesApplier())
      // Token accounting: one append-only row per assistant reply, deferred until the topic/reply
      // exist locally (a reply's usage is summed, so the union of devices never double counts).
      .register('assistant.usage', new UsageApplier())
      // Scheduled tasks reference a session/workspace by portable identity; runs are append-only
      // history rows keyed to a schedule and defer until the schedule exists locally.
      .register('assistant.schedules', new SchedulesApplier())
      .register('assistant.schedule-runs', new ScheduleRunsApplier())
      // Plugin data: one entity per plugin, applied to a local store of record only. The rows are
      // delivered to the plugin by the effect runner after the transaction (`onApplied` below).
      .register('plugins.state', new PluginsStateApplier())
      // Settings live in `settings.json` (electron-store), not PGlite: the applier writes the
      // whitelisted portable keys through this port when a remote change arrives. The local-write
      // half is wired in `ipc/settings.ts` through the shared `settings-sync` module.
      .register('settings.app', new SettingsApplier(createSettingsAppStorePort(settingsStore)))
  )
}

function isVaultUnlocked(): boolean {
  // An uninitialized profile has no key; a key mismatch is a hard stop even when a key exists,
  // because pushing under a different identity would corrupt the account's decryptability.
  if (hasAccountKeyConflict()) return false
  try {
    const status = getDataPlatformService().status()
    return status.ok && status.data.state === 'unlocked'
  } catch (error) {
    logger.warn('[DataPlatformSync] Failed to read the vault state:', error)
    return false
  }
}

/**
 * Finer-grained key state for the scheduler's paused reason: a vault that cannot be opened needs a
 * factor, while a profile without any key needs the account restore / initialization path.
 */
function dataKeyState(): 'unlocked' | 'locked' | 'uninitialized' {
  if (hasAccountKeyConflict()) return 'locked'
  try {
    const status = getDataPlatformService().status()
    return status.ok ? status.data.state : 'uninitialized'
  } catch (error) {
    logger.warn('[DataPlatformSync] Failed to read the data key state:', error)
    return 'uninitialized'
  }
}

function isOnline(): boolean {
  try {
    return net.isOnline()
  } catch {
    // If the platform probe itself fails, let the request decide: a network error backs off safely.
    return true
  }
}

function setAvailability(enabled: boolean, dataApiVersion: number, reason: string | null): void {
  availability = Object.freeze({ enabled, dataApiVersion, reason })
}

/** Current loop readiness, for the Data Platform page's sync status. */
export function getDataPlatformSyncAvailability(): DataPlatformSyncAvailability {
  return availability
}

/**
 * Live scheduler / data-API state for the `syncStatus` DTO.
 *
 * `scheduler` is null while no loop exists (signed out, unsupported server, account switch); the
 * availability half is always reported so the page can explain why sync is off.
 */
function readSyncRuntimeStatus(): SyncRuntimeStatus {
  return {
    scheduler: loopRuntime.scheduler === null ? null : loopRuntime.scheduler.getState(),
    availability
  }
}

/**
 * Transport available for a per-entity account purge.
 *
 * The purge is only attempted while all three hold: a sync loop exists (signed in and the account
 * server advertises the data API), the session is still the active one, and the vault is unlocked.
 * The local half of a forget never depends on this: when it returns null the IPC result reports
 * `pending: true` and the queued tombstone converges on a later cycle.
 */
function readForgetTransport(): CloudTransport | null {
  const current = loopRuntime.transport
  if (current === null) return null
  if (!isLatticeLoggedIn() || !isVaultUnlocked()) return null
  return current
}

/** The signed-in account's identity, or `null` when the session is logged out. */
function currentSessionUserId(): string | null {
  const snapshot = getLatticeSessionSnapshot()
  if (!snapshot.loggedIn) return null
  return snapshot.user?.id || snapshot.user?.username || 'lattice-session'
}

function identityOf(view: LatticeSessionView): string {
  return view.user?.id || view.user?.username || 'lattice-session'
}

function handleSessionChanged(view: LatticeSessionView): void {
  const userId = view.loggedIn ? identityOf(view) : null
  void reconcileSession(userId).catch((error) => {
    logger.warn(
      '[DataPlatformSync] Failed to reconcile the sync loop with the account state:',
      error
    )
  })
}

/**
 * Database swap signal: `setDatabaseInstance()` installed a new PGlite instance (or detached the
 * old one). A loop bound to the previous instance can no longer query it, so it is stopped cleanly
 * and rebuilt against the instance that is installed now.
 */
function handleDatabaseInstanceChanged(db: Database | null): void {
  if (db === null) {
    // The current instance is already closed at this point: stop the loop so no cycle keeps
    // querying it while the swap (vault migration / profile reconnect) is in progress.
    if (loopRuntime.scheduler !== null) databaseReplacementPending = true
    void loopRuntime.stop('The database is being replaced').catch((error) => {
      logger.warn('[DataPlatformSync] Failed to stop the sync loop for the database swap:', error)
    })
    return
  }
  void alignWithDatabase(db).catch((error) => {
    logger.warn('[DataPlatformSync] Failed to rebind the sync loop to the new database:', error)
  })
}

/**
 * Aligns the loop with the database that is installed now: rebuild when it is bound to another
 * instance, start it when it is not running, and report the rebind so the log shows the recovery.
 */
async function alignWithDatabase(db: Database): Promise<void> {
  const wasReplaced = databaseReplacementPending
  databaseReplacementPending = false
  const userId = currentSessionUserId()
  if (userId === null || !isLatticeLoggedIn()) {
    activeUserId = null
    await loopRuntime.stop('Signed out')
    return
  }
  const accountChanged = activeUserId !== null && activeUserId !== userId
  const running = loopRuntime.scheduler !== null
  activeUserId = userId
  if (running && loopRuntime.database !== db) {
    await loopRuntime.rebind(accountChanged ? 'Account changed' : 'Database instance changed')
  } else if (!running) {
    await loopRuntime.ensureStarted()
  }
  if (wasReplaced && loopRuntime.scheduler !== null) {
    logger.info('[DataPlatformSync] Sync rebound to the new database instance')
  }
}

/**
 * Entry point from the `@cloud` seam. Idempotent: only the first call subscribes, and the initial
 * attempt is a no-op when there is no session yet.
 */
export function installDataPlatformSync(): void {
  if (sessionUnsubscribe !== null || databaseUnsubscribe !== null) return
  // Registered once for the connected lifetime: the provider reads the current globals, so it also
  // reports "signed out" / "unsupported" before a loop exists. A pristine build never gets here.
  setSyncRuntimeStatusProvider({ read: readSyncRuntimeStatus })
  setEntityForgetTransportProvider({ read: readForgetTransport })
  sessionUnsubscribe = onLatticePluginSessionChanged(handleSessionChanged)
  databaseUnsubscribe = onDatabaseInstanceChanged(handleDatabaseInstanceChanged)
  void reconcileSession(currentSessionUserId()).catch((error) => {
    logger.warn('[DataPlatformSync] Failed to install the sync loop:', error)
  })
}

/** Aligns the running loop with the current session (start, stop, or rebuild after a switch). */
async function reconcileSession(userId: string | null): Promise<void> {
  if (userId === null || !isLatticeLoggedIn()) {
    activeUserId = null
    await loopRuntime.stop('Signed out')
    return
  }
  const accountChanged = activeUserId !== null && activeUserId !== userId
  if (
    loopRuntime.scheduler !== null &&
    activeUserId === userId &&
    loopRuntime.database === getDatabaseRef()
  ) {
    return
  }
  activeUserId = userId
  if (loopRuntime.scheduler !== null) {
    await loopRuntime.rebind(accountChanged ? 'Account changed' : 'Database instance changed')
    return
  }
  await loopRuntime.ensureStarted()
}

async function startLoop(userId: string): Promise<SyncLoopHandle | null> {
  // A key conflict is a hard stop: this device's data key differs from the account's escrowed key,
  // so any pull would fail authentication and any push would become unreadable elsewhere. The Vault
  // page reports the conflict; syncing resumes only after it is resolved.
  if (hasAccountKeyConflict()) {
    setAvailability(
      false,
      0,
      getAccountKeyConflict() ?? 'The local data key conflicts with the account'
    )
    return null
  }
  // The account data space is being swapped: the database this loop would bind to is about to be
  // closed (a store bound to it would fail forever afterwards). `resumeLatticeAfterProfileSwitch()`
  // broadcasts the new session once the swap is done, and that broadcast retries this start.
  if (isProfileSwitchInProgress()) {
    setAvailability(false, 0, 'The account data space is switching')
    return null
  }

  // Password-less data-key bootstrap for a restored session (no account password is available
  // here). The loop still starts so the page can show the right paused reason; it resumes
  // automatically once a key exists.
  const prepared = await getDataPlatformService().prepareDataKey()
  if (!prepared.ok) {
    logger.info(
      `[DataPlatformSync] Data key not ready (${prepared.code}): ${prepared.message}; the loop starts paused`
    )
    if (prepared.code !== 'vault-locked') scheduleKeyProvisionRetry(userId)
  } else if (prepared.data.created) {
    logger.info('[DataPlatformSync] Provisioned a device data key for the restored session')
  }

  // 1. Capability gate. A server without `/v1/data` answers 404 → version 0, which is the
  //    negotiated "unsupported" outcome, not an error. The decorator is built first so the same
  //    encrypted transport is used for every operation, including this probe (which is delegated).
  let transport: CloudTransport
  let dataApiVersion: number
  try {
    transport = new EncryptedCloudTransport({
      inner: await createLatticeDataTransport(),
      // The process-wide vault instance the IPC/backup surface uses: exactly one unlocked master
      // key in the process, and no second vault.json reader that could disagree about the lock.
      cipher: new VaultPayloadCipher(getVaultService(app.getPath('userData')))
    })
    const capabilities = await transport.capabilities()
    dataApiVersion = capabilities.dataApiVersion
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Logged once per sign-in attempt (not per tick): the loop is not started, so there is no
    // retry loop to spam the log. A transient failure is retried on the next login event.
    logger.warn(
      `[DataPlatformSync] Data API capability check failed; cloud sync stays off: ${message}`
    )
    setAvailability(false, 0, message)
    return null
  }
  if (dataApiVersion < DATA_API_VERSION) {
    const message = 'The account server does not support the data API'
    // Log once per observed version, not on every session broadcast: several broadcasts (login
    // restore, plugin session, focus) can re-enter this start path while the loop stays off.
    if (lastUnsupportedVersion !== dataApiVersion) {
      lastUnsupportedVersion = dataApiVersion
      logger.info(
        `[DataPlatformSync] Lattice advertises data API version ${dataApiVersion} (need ${DATA_API_VERSION}); ` +
          'local data keeps working without cloud sync'
      )
    }
    setAvailability(false, dataApiVersion, message)
    return null
  }
  lastUnsupportedVersion = null
  if (!isCurrentSession(userId)) return null

  // 2. Store + engine against the database instance installed right now. The instance is also the
  //    binding identity returned to `SyncLoopRuntime`: when a later swap replaces it, `rebind()`
  //    rebuilds against the new one instead of querying the closed PGlite instance forever.
  let database: Database
  let db: Orm
  let store: PgliteSyncStore
  try {
    database = await getDatabaseInstanceWhenAvailable()
    db = ormForClient(database.getDatabase())
    store = new PgliteSyncStore(db, {
      stateId: DATA_PLATFORM_SYNC_STATE_ID,
      deviceId: getDataPlatformDeviceId(),
      applier: createApplierRegistry(),
      // The `plugins.state` applier is DB-only; its rows are delivered to the plugins after the pull
      // transaction commits, through the core effect runner (no plugin code inside the transaction).
      onApplied: flushPluginStateEffects
    })
    await store.initialize()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.warn(
      `[DataPlatformSync] Failed to open the local sync store; cloud sync stays off: ${message}`
    )
    setAvailability(false, dataApiVersion, message)
    return null
  }
  if (!isCurrentSession(userId)) return null

  const engine = new SyncEngine({
    transport,
    store,
    deviceId: getDataPlatformDeviceId(),
    scope: readEnabledDatasets,
    // Shared with the change recorder: local edits must sort after remote changes already applied.
    clock: hlcClock,
    maxConflictAttempts: DATA_PLATFORM_MAX_CONFLICT_ATTEMPTS
  })

  // 3. Scheduler. The engine keeps its own lock; the scheduler only collapses triggers so at most
  //    one cycle is in flight at a time.
  const signals: SchedulerSignals = {
    isOnline,
    isVaultUnlocked,
    dataKeyState,
    isSignedIn: () => isLatticeLoggedIn()
  }
  const nextScheduler = new SyncScheduler({
    runner: {
      syncOnce: () => engine.syncOnce(),
      resetSync: () => engine.resetSync()
    },
    clock: systemClock,
    signals,
    log: (message, error) => logger.warn(message, error)
  })
  // Expose the same transport to the per-entity forget purge. It is only read while the loop exists
  // and the vault is unlocked (`readForgetTransport`); the handle's `release()` drops it with the
  // loop.
  // Wake the loop after every recorded local write (debounced by the scheduler). Registered only
  // while a loop exists; the handle's `release()` clears it so a stale scheduler is never poked.
  setLocalChangeListener(() => nextScheduler.requestPush())
  lastScopeSignature = scopeSignature()
  settingsUnsubscribe = settingsStore.onDidChange(SETTINGS_SECTION, handleSettingsChanged)
  nextScheduler.start()
  // The lock screen seals the profile only after active work drains; include a running sync cycle.
  deferredSealProbeOff = registerDeferredSealWorkProbe(() => nextScheduler.getState().running)
  setAvailability(true, dataApiVersion, null)
  logger.info(
    `[DataPlatformSync] Sync loop started (data API v${dataApiVersion}, ` +
      `datasets: ${lastScopeSignature || 'none'})`
  )
  return {
    database,
    scheduler: nextScheduler,
    transport,
    release: () => {
      // Clear the local-write hook and the lock-screen probe before the scheduler stops: a write
      // that lands during shutdown must not reach a loop that is about to disappear.
      setLocalChangeListener(null)
      if (deferredSealProbeOff !== null) {
        deferredSealProbeOff()
        deferredSealProbeOff = null
      }
      if (settingsUnsubscribe !== null) {
        settingsUnsubscribe()
        settingsUnsubscribe = null
      }
    }
  }
}

/** True while the session that requested the start is still the active, signed-in one. */
function isCurrentSession(userId: string): boolean {
  return activeUserId === userId && isLatticeLoggedIn() && !isProfileSwitchInProgress()
}

/** Called by `settingsStore` when `dataPlatform.*` changes; only a real scope change matters. */
function handleSettingsChanged(): void {
  const current = loopRuntime.scheduler
  if (current === null) return
  const signature = scopeSignature()
  if (signature === lastScopeSignature) return
  lastScopeSignature = signature
  logger.info('[DataPlatformSync] Sync scope changed; resetting sync progress and resyncing')
  void current.onScopeChanged().catch((error) => {
    logger.warn('[DataPlatformSync] Resync after a scope change failed:', error)
  })
}
