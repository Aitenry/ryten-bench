import logger from 'electron-log'
import { Database } from './loading'
import { DATABASE_NOT_INITIALIZED_MESSAGE } from './readiness'

// Database singleton (kept as a module-level variable)
let database: Database | null = null
// Monotonic counter of installed instances (see getDatabaseGeneration).
let databaseGeneration = 0
// Used to track the initialization process
let initializationPromise: Promise<void> | null = null
// True once the initialization promise settled (successfully or not): callers can then tell
// "startup is still running / gated" apart from "startup finished and the database is unavailable".
let initializationSettled = false
// Resolvers waiting for a database instance to be installed (see waitForDatabaseAvailability).
let databaseAvailableWaiters: Array<() => void> = []
// Observers notified after the installed instance changed (see onDatabaseInstanceChanged).
const instanceListeners = new Set<(db: Database | null) => void>()

/**
 * Signal that initialization has **started**.
 *
 * Why this is needed: initialization only begins at `createLoadingWindow()` (that is when
 * `setInitializationPromise` is called), while `initPluginHost()` runs **before** it — external
 * plugins' main modules are required at that point, and a plugin creating tables during load
 * (which the workshop-generated `main/db/ddl.ts` does) would hit the state of "no instance and no
 * initialization in progress", receiving `Database has not been initialized yet.` and then every
 * channel would get that **cached** failure (observed with the user's personal-ledger: a wall of
 * errors at startup until a restart fixed it).
 *
 * With this signal, `getDatabaseInstance()` **waits for initialization to start** instead of
 * throwing immediately when it has not begun yet.
 */
let markInitStarted: () => void = () => {}
const initStarted = new Promise<void>((resolve) => {
  markInitStarted = resolve
})
let initStartedFlag = false
function noteInitStarted(): void {
  if (initStartedFlag) return
  initStartedFlag = true
  markInitStarted()
}

/**
 * Upper bound for waiting until initialization "starts" (milliseconds).
 *
 * During a normal startup this takes tens of milliseconds; it only runs to the limit when
 * initialization is never triggered (e.g. the main flow throws inside whenReady). The bound exists
 * so callers are **not hung forever**: better to report "not initialized" than to hang silently.
 */
const INIT_START_WAIT_MS = 20_000

/**
 * Subscribe to database instance changes (swap signal).
 *
 * {@link setDatabaseInstance} is the single point where a PGlite instance replaces the current one:
 * the startup hand-off, the vault-creation migration to encrypted-at-rest storage, the in-place
 * account-switch reconnect and the unlock reopen all go through it. Background loops that capture
 * the instance (the cloud sync loop's store/engine) cannot survive such a swap, so they rebuild on
 * this signal instead of polling or failing one cycle per query.
 *
 * @returns Unsubscribe function.
 */
export function onDatabaseInstanceChanged(listener: (db: Database | null) => void): () => void {
  instanceListeners.add(listener)
  return () => {
    instanceListeners.delete(listener)
  }
}

/** Notifies observers after an actual change; a listener failure must never break the swap itself. */
function notifyDatabaseInstanceChanged(db: Database | null): void {
  for (const listener of [...instanceListeners]) {
    try {
      listener(db)
    } catch (error) {
      logger.warn('[Database] Database instance change listener failed:', error)
    }
  }
}

/** Inject the database instance (called by the initialization flow) */
export function setDatabaseInstance(db: Database | null): void {
  const previous = database
  database = db
  if (db) {
    noteInitStarted()
    // An instance is available again (startup finished, unlock reopened a sealed profile):
    // release callers that parked themselves instead of failing with "not initialized".
    const waiters = databaseAvailableWaiters
    databaseAvailableWaiters = []
    for (const resolve of waiters) resolve()
  }
  if (db !== previous) {
    // An actual swap (install, close, lock, account switch): work that captured the previous
    // generation must not be recorded against the new instance. See getDatabaseGeneration.
    databaseGeneration += 1
    notifyDatabaseInstanceChanged(db)
  }
}

/**
 * Generation of the currently installed database instance.
 *
 * Increments on every install/detach. Work that can outlive a swap (a scheduled run finishing
 * while an in-place account switch reconnects another account's database) captures the generation
 * before it starts and checks it before recording anything: a parked write must be dropped rather
 * than silently land in the new account's data space.
 */
export function getDatabaseGeneration(): number {
  return databaseGeneration
}

/** Inject the initialization Promise (called by the loading-window creation flow) */
export function setInitializationPromise(promise: Promise<void> | null): void {
  initializationPromise = promise
  initializationSettled = false
  if (promise) {
    noteInitStarted()
    // Only the settlement flag is needed here; both branches consume the promise so a rejecting
    // initialization promise is not reported as an unhandled rejection because of this tracker.
    void promise.then(
      () => {
        initializationSettled = true
      },
      () => {
        initializationSettled = true
      }
    )
  }
}

/** Get the in-progress initialization Promise (may be null) */
export function getInitializationPromise(): Promise<void> | null {
  return initializationPromise
}

/** Get the database instance reference (accessed directly for shutdown cleanup etc., without waiting for initialization) */
export function getDatabaseRef(): Database | null {
  return database
}

/**
 * Whether the database is currently open.
 *
 * `false` during startup before initialization completes. With encrypted-at-rest storage the
 * database stays open while the lock screen is up (locking flushes a snapshot and drops the vault
 * master key but keeps the database key), so background AI/scheduled work keeps running; the
 * legacy plaintext layout still closes the database when the profile is sealed on lock.
 *
 * Background loops use this to pause quietly instead of hammering a closed database and logging an
 * error every tick; the renderer-facing handlers treat it as "nothing to show right now" rather
 * than a failure.
 */
export function isDatabaseReady(): boolean {
  // A closed store is not ready even while its instance is still installed: `close()` flushes the
  // final encrypted snapshot first (about a second for a large database) and every query during
  // that window throws "The database connection is closed". Background loops must stay quiet then.
  return database !== null && database.isOpen
}

/**
 * Wait for initialization to **start** (returns immediately if it has already started).
 * The upper bound is `INIT_START_WAIT_MS`: better to report "not initialized" than to hang the
 * caller forever.
 */
async function waitForInitStart(): Promise<void> {
  if (initializationPromise) return
  await Promise.race([
    initStarted,
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, INIT_START_WAIT_MS)
      // The timer does not hold the event loop (the caller waits on the signal above; this is only a fallback)
      timer.unref?.()
    })
  ])
}

/**
 * Get the initialized database instance.
 *
 * All three states wait instead of "throwing when there is no instance":
 * - instance ready → return it directly;
 * - initialization in progress → wait for it to complete;
 * - **initialization has not started yet** (the case during plugin loading) → wait for it to start,
 *   then wait for it to complete.
 *
 * @returns Promise<Database> The initialized database instance
 */
export async function getDatabaseInstance(): Promise<Database> {
  if (database) {
    return database
  }

  await waitForInitStart()

  if (initializationPromise) {
    // If initialization is in progress, wait for it to complete
    await initializationPromise
    if (database) {
      return database
    }
  }

  // Timed out / initialization already finished without an instance (initialization failed): report the error truthfully
  throw new Error(DATABASE_NOT_INITIALIZED_MESSAGE)
}

/**
 * Readiness guard for optional work (plugin `ensureSchema` bootstrap, diagnostic IPC handlers).
 *
 * - the database is ready → return it;
 * - startup has not started / is still running (including being parked at the vault gate) → wait
 *   for initialization, then return the instance (or `null` when initialization finished without
 *   one — a locked or failed profile);
 * - startup already finished without an instance (locked profile) → `null` immediately.
 *
 * It never throws and never logs: callers decide whether to answer neutrally or wait themselves.
 */
export async function waitForDatabaseDuringInitialization(): Promise<Database | null> {
  if (database) return database
  await waitForInitStart()
  if (initializationPromise && !initializationSettled) {
    await initializationPromise
  }
  return database
}

/**
 * Resolves once a database instance is installed (immediately when one already is).
 *
 * Used by background callers that must not fail while the profile is deliberately locked: they wait
 * for the next successful open instead of producing a rejection on every tick.
 */
export function waitForDatabaseAvailability(): Promise<void> {
  if (database !== null) return Promise.resolve()
  return new Promise<void>((resolve) => {
    databaseAvailableWaiters.push(resolve)
  })
}

/**
 * Database instance for work that should run as soon as the database is available.
 *
 * Unlike {@link getDatabaseInstance} this waits across a lock/unlock cycle: the legacy layout closes
 * the database while the lock screen is up (and the encrypted layout can be parked at the startup
 * gate), so throwing there only turned background/plugin work into error spam. The wait has no
 * timeout because the promise is not held by the process (app quit does not depend on it); callers
 * that need an immediate answer use {@link waitForDatabaseDuringInitialization} or
 * `runDatabaseReadinessGuarded` instead.
 */
export async function getDatabaseInstanceWhenAvailable(): Promise<Database> {
  if (database) return database
  await waitForInitStart()
  if (initializationPromise && !initializationSettled) {
    await initializationPromise
  }
  // The waiter is only released after `setDatabaseInstance()` installed an instance; the loop keeps
  // the type honest and is robust against a spurious wake-up.
  for (;;) {
    if (database) return database
    await waitForDatabaseAvailability()
  }
}

/**
 * Wait for initialization to complete.
 * During main-window warm-up the renderer may start before initialization finishes: settings and
 * lock-screen reads must wait for initialization (workspace migration writes back
 * activeWorkspaceId) to finish before returning, to avoid observing pre-migration state.
 *
 * When initialization has **not started** yet, also wait for it to start first (this is the case
 * when plugins call this function during loading; see `waitForInitStart`).
 */
export async function awaitInitialized(): Promise<void> {
  await waitForInitStart()
  if (initializationPromise) await initializationPromise
}
