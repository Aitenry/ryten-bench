/**
 * `BackupMaintenance` — the scheduled background job that keeps the local backup store healthy.
 *
 * Today a backup is only created when the user clicks "Create backup"; nothing re-reads the chunks,
 * applies retention or reclaims the bytes of deleted backups. This job ties three already-tested
 * store operations into a cycle:
 *
 * 1. **Verify** the newest `verifyNewest` (default 3) backups: every chunk is read, authenticated and
 *    hash-checked. A backup that fails is *reported* as corrupt; verification never deletes or
 *    rewrites it, so the user can still try a restore or inspect the store before deciding.
 * 2. **Retention** (`applyRetention({ keepLast, keepWeeklyDays })`): pinned backups survive by
 *    construction, and the catalog's invalid entries (a missing or unreadable manifest) are not part
 *    of the valid set the policy runs over, so they are never deleted automatically either.
 * 3. **Garbage collection** (`garbageCollect()`): removes the chunk files no live manifest references
 *    and reports the bytes freed. When an unreadable backup exists the store defers GC, because it
 *    cannot know which chunks that backup still needs; the job logs the deferral instead of guessing.
 *
 * The cycle runs once on `start()` and then daily at a configurable local wall-clock time (03:00 by
 * default). `runNow()` exposes the same cycle to the app/UI. At most one cycle runs at a time: a
 * trigger that arrives while a cycle is in flight joins it instead of queueing a second run.
 *
 * Failure model: a cycle never throws to the caller. A failing store operation is logged through the
 * injected {@link Logger} and recorded in {@link BackupMaintenanceState.lastError}; the state and the
 * cycle counters are updated in `finally`, so the UI can always explain what the last run did.
 *
 * The module is Electron-free: the clock, logger and state subscriber are injected ports, which is
 * what makes the daily schedule and the single-flight behaviour testable with a fake clock. The app
 * module (`app/backup-maintenance-job.ts`) supplies the real `setInterval` clock and `electron-log`.
 */
import { BackupError, describeError, isBackupError } from './errors.ts'
import {
  DEFAULT_KEEP_LAST,
  DEFAULT_KEEP_WEEKLY_DAYS,
  type BackupListEntry,
  type BackupVerification,
  type RetentionOptions,
  type RetentionResult,
  type ValidBackupListEntry
} from './manager.ts'

/** Number of newest backups verified on every cycle when the caller does not override it. */
export const DEFAULT_VERIFY_NEWEST = 3
/** Local hour of the default daily run (03:00). */
export const DEFAULT_MAINTENANCE_HOUR = 3
/** Local minute of the default daily run. */
export const DEFAULT_MAINTENANCE_MINUTE = 0
/** One day in milliseconds; the maintenance cadence is one day. */
export const MAINTENANCE_DAY_MS = 24 * 60 * 60 * 1000

/** The backup operations the maintenance job drives (the `BackupManager` satisfies this). */
export interface BackupStore {
  /** Catalog snapshot, newest valid backups first followed by the invalid ones. */
  list(): Promise<readonly BackupListEntry[]>
  /** Re-reads and authenticates every chunk of one backup; throws when it is corrupt. */
  verify(id: string): Promise<BackupVerification>
  /** Applies the retention policy; pinned and invalid backups are never deleted. */
  applyRetention(options?: RetentionOptions): Promise<RetentionResult>
  /** Removes chunk files no live manifest references; returns the freed bytes. */
  garbageCollect(): Promise<number>
}

/** Injected timers/clock so the daily schedule is testable without waiting a day. */
export interface Clock {
  /** Registers a repeating callback; returns an opaque handle for `clearInterval`. */
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
  /** Current epoch milliseconds (also used for `lastRunAt` and `nextRunAt`). */
  now(): number
}

/** Minimal logging seam; the app adapter forwards to `electron-log`. */
export interface Logger {
  info(message: string): void
  warn(message: string, error?: unknown): void
  error(message: string, error?: unknown): void
}

/** Counters of one maintenance cycle. All of them are zero when the cycle failed before that step. */
export interface BackupMaintenanceResult {
  /** Backups that were re-read and fully verified. */
  readonly verified: number
  /** Backups whose verification failed plus unreadable catalog entries found during the cycle. */
  readonly corrupt: number
  /** Backups removed by the retention policy. */
  readonly deleted: number
  /** Bytes freed by garbage collection (0 when the store deferred it). */
  readonly freedBytes: number
}

/** Snapshot for the Data Platform page; timestamps are epoch milliseconds. */
export interface BackupMaintenanceState {
  /** When the last cycle finished (success or failure); `null` before the first run. */
  readonly lastRunAt: number | null
  /** When the next daily cycle is due; `null` while stopped. */
  readonly nextRunAt: number | null
  /** True while a cycle is executing. */
  readonly running: boolean
  /** Counters of the last finished cycle; `null` before the first run. */
  readonly lastResult: BackupMaintenanceResult | null
  /** Human-readable failure of the last cycle, or `null` when it succeeded (or is still running). */
  readonly lastError: string | null
}

/** Why a cycle was triggered; recorded in the log only. */
export type BackupMaintenanceRunReason = 'startup' | 'scheduled' | 'manual'

export interface BackupMaintenanceOptions {
  /** The backup store to maintain (the `BackupManager`). */
  readonly store: BackupStore
  /** Timers and the wall clock used for scheduling and timestamps. */
  readonly clock: Clock
  /** Failure/activity log sink. */
  readonly logger: Logger
  /** State subscriber (for the UI). Errors thrown by it are logged, never propagated. */
  readonly onState?: (state: BackupMaintenanceState) => void
  /** How many of the newest valid backups to verify per cycle; defaults to 3. */
  readonly verifyNewest?: number
  /** Local wall-clock hour of the daily cycle (0–23); defaults to 3. */
  readonly hour?: number
  /** Local wall-clock minute of the daily cycle (0–59); defaults to 0. */
  readonly minute?: number
  /** Retention: number of newest unpinned backups to keep; defaults to 10. */
  readonly keepLast?: number
  /** Retention: keep one backup per ISO week for this many days; defaults to 90. */
  readonly keepWeeklyDays?: number
}

function errorMessage(error: unknown): string {
  return describeError(error)
}

/**
 * Whether a cycle failed only because the vault locked while it ran.
 *
 * A locked profile is a paused state, not a backup defect: the app layer stops the loop before
 * locking the vault, so this is the defensive race case. It must not produce an `[error]` line or a
 * `lastError` the UI would show as a maintenance failure.
 */
function isVaultLockedFailure(error: unknown): boolean {
  return isBackupError(error) && error.code === 'vault-locked'
}

function readIntegerOption(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  name: string
): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new BackupError(
      'invalid-argument',
      `BackupMaintenance ${name} must be an integer between ${min} and ${max}`
    )
  }
  return value
}

function isValidEntry(entry: BackupListEntry): entry is ValidBackupListEntry {
  return entry.valid
}

/**
 * Epoch milliseconds of the next local `hour:minute` strictly after `now`.
 *
 * The daily cycle is defined in local wall-clock time (03:00 by default), so the target is built on
 * a local `Date`; the caller re-arms after every cycle, which keeps the schedule correct across
 * daylight-saving changes instead of drifting by a fixed 24-hour period.
 */
export function nextMaintenanceOccurrence(now: number, hour: number, minute: number): number {
  const target = new Date(now)
  target.setHours(hour, minute, 0, 0)
  let next = target.getTime()
  if (next <= now) {
    target.setDate(target.getDate() + 1)
    next = target.getTime()
  }
  // A DST transition can move the constructed local time to a past instant; never return one.
  if (next <= now) next += MAINTENANCE_DAY_MS
  return next
}

export class BackupMaintenance {
  private readonly store: BackupStore
  private readonly clock: Clock
  private readonly logger: Logger
  private readonly onState: ((state: BackupMaintenanceState) => void) | undefined
  private readonly verifyNewest: number
  private readonly hour: number
  private readonly minute: number
  private readonly keepLast: number
  private readonly keepWeeklyDays: number
  private readonly listeners = new Set<(state: BackupMaintenanceState) => void>()

  private started = false
  private running = false
  private timer: unknown = null
  private inFlight: Promise<void> | null = null
  private lastRunAt: number | null = null
  private nextRunAt: number | null = null
  private lastResult: BackupMaintenanceResult | null = null
  private lastError: string | null = null

  constructor(options: BackupMaintenanceOptions) {
    if (!options || typeof options !== 'object') {
      throw new BackupError('invalid-argument', 'BackupMaintenance requires an options object')
    }
    const store = options.store
    if (
      !store ||
      typeof store.list !== 'function' ||
      typeof store.verify !== 'function' ||
      typeof store.applyRetention !== 'function' ||
      typeof store.garbageCollect !== 'function'
    ) {
      throw new BackupError('invalid-argument', 'BackupMaintenance requires a BackupStore')
    }
    const clock = options.clock
    if (
      !clock ||
      typeof clock.setInterval !== 'function' ||
      typeof clock.clearInterval !== 'function' ||
      typeof clock.now !== 'function'
    ) {
      throw new BackupError('invalid-argument', 'BackupMaintenance requires a Clock')
    }
    const logger = options.logger
    if (
      !logger ||
      typeof logger.info !== 'function' ||
      typeof logger.warn !== 'function' ||
      typeof logger.error !== 'function'
    ) {
      throw new BackupError('invalid-argument', 'BackupMaintenance requires a Logger')
    }
    if (options.onState !== undefined && typeof options.onState !== 'function') {
      throw new BackupError('invalid-argument', 'BackupMaintenance onState must be a function')
    }
    this.store = store
    this.clock = clock
    this.logger = logger
    this.onState = options.onState
    this.verifyNewest = readIntegerOption(
      options.verifyNewest,
      DEFAULT_VERIFY_NEWEST,
      0,
      Number.MAX_SAFE_INTEGER,
      'verifyNewest'
    )
    this.hour = readIntegerOption(options.hour, DEFAULT_MAINTENANCE_HOUR, 0, 23, 'hour')
    this.minute = readIntegerOption(options.minute, DEFAULT_MAINTENANCE_MINUTE, 0, 59, 'minute')
    this.keepLast = readIntegerOption(
      options.keepLast,
      DEFAULT_KEEP_LAST,
      0,
      Number.MAX_SAFE_INTEGER,
      'keepLast'
    )
    this.keepWeeklyDays = readIntegerOption(
      options.keepWeeklyDays,
      DEFAULT_KEEP_WEEKLY_DAYS,
      0,
      Number.MAX_SAFE_INTEGER,
      'keepWeeklyDays'
    )
  }

  /**
   * Runs the startup cycle (verify → retention → GC) and arms the daily timer. Idempotent while
   * started. A failed cycle is reported in the state, not thrown: `start()` always resolves.
   */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.emit()
    await this.runCycle('startup')
    if (this.started) this.armTimer()
  }

  /**
   * Stops scheduling and waits for an in-flight cycle. Idempotent; `start()` can be called again
   * afterwards (the next start runs a fresh startup cycle).
   */
  async stop(): Promise<void> {
    this.started = false
    this.clearTimer()
    this.nextRunAt = null
    this.emit()
    await this.inFlight
  }

  /**
   * Runs one maintenance cycle immediately (the app/UI "run now" action) and resolves with the
   * resulting state. Never rejects; when a cycle is already running, joins that cycle instead of
   * starting a second one.
   */
  async runNow(): Promise<BackupMaintenanceState> {
    await this.runCycle('manual')
    return this.getState()
  }

  /** Resolves once no maintenance cycle is executing (useful for shutdown and tests). */
  async whenIdle(): Promise<void> {
    await this.inFlight
  }

  getState(): BackupMaintenanceState {
    return {
      lastRunAt: this.lastRunAt,
      nextRunAt: this.nextRunAt,
      running: this.running,
      lastResult: this.lastResult,
      lastError: this.lastError
    }
  }

  /** Subscribes to state changes; returns an unsubscribe function. */
  subscribe(listener: (state: BackupMaintenanceState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  /**
   * Single-flight entry point: the first trigger creates the cycle, every trigger that arrives
   * while it runs gets the same promise. The cycle itself catches all failures, so this promise
   * never rejects.
   */
  private runCycle(reason: BackupMaintenanceRunReason): Promise<void> {
    if (this.inFlight !== null) return this.inFlight
    const task = this.executeCycle(reason)
    const tracked = task
      .catch((error: unknown) => {
        // Defensive: `executeCycle` catches every store failure itself, but a failure must never
        // reach the caller of `start()`/`runNow()`, so even an unexpected throw is reported here.
        this.running = false
        this.lastError = errorMessage(error)
        this.logger.error('[BackupMaintenance] Unexpected maintenance cycle failure', error)
        this.emit()
      })
      .finally(() => {
        if (this.inFlight === tracked) this.inFlight = null
      })
    this.inFlight = tracked
    return tracked
  }

  private async executeCycle(reason: BackupMaintenanceRunReason): Promise<void> {
    this.running = true
    this.emit()
    const result = { verified: 0, corrupt: 0, deleted: 0, freedBytes: 0 }
    let failure: string | null = null
    try {
      const entries = await this.store.list()
      const valid = entries.filter(isValidEntry)
      const invalid = entries.filter((entry) => !entry.valid)

      // 1. Verify the newest valid backups. Verification is read-only: a corrupt backup is reported
      //    below but never deleted or marked on disk (the manifest format stays unchanged).
      for (const entry of valid.slice(0, this.verifyNewest)) {
        try {
          await this.store.verify(entry.id)
          result.verified += 1
          this.logger.info(`[BackupMaintenance] Verified backup "${entry.id}"`)
        } catch (error) {
          result.corrupt += 1
          this.logger.warn(`[BackupMaintenance] Backup "${entry.id}" failed verification`, error)
        }
      }
      // A backup whose manifest cannot be read cannot be verified at all; report it as corrupt and
      // leave it for the user. Retention already ignores it and GC below is deferred while it exists.
      if (invalid.length > 0) {
        result.corrupt += invalid.length
        for (const entry of invalid) {
          this.logger.warn(
            `[BackupMaintenance] Backup "${entry.id}" is unreadable and was kept: ${entry.error.message}`
          )
        }
      }

      // 2. Retention: keep the newest N plus one per ISO week. Pinned backups are always kept and the
      //    invalid entries above are not part of the policy input, so neither can be deleted here.
      const retention = await this.store.applyRetention({
        keepLast: this.keepLast,
        keepWeeklyDays: this.keepWeeklyDays
      })
      result.deleted = retention.deleted.length
      if (retention.deleted.length > 0) {
        this.logger.info(
          `[BackupMaintenance] Retention kept ${retention.kept.length} and deleted ` +
            `${retention.deleted.length} backup(s)`
        )
      }

      // 3. GC: reclaim chunks no live manifest references. An unreadable manifest may still need any
      //    chunk, so the store defers the collection; report that instead of claiming reclaimed bytes.
      if (invalid.length === 0) {
        result.freedBytes = await this.store.garbageCollect()
        if (result.freedBytes > 0) {
          this.logger.info(
            `[BackupMaintenance] Garbage collection freed ${result.freedBytes} bytes`
          )
        }
      } else {
        this.logger.info(
          '[BackupMaintenance] Garbage collection deferred: an unreadable backup may need its chunks'
        )
      }
    } catch (error) {
      if (isVaultLockedFailure(error)) {
        // The profile held a locked/uninitialized vault when the cycle read the store: report the
        // run as paused (no `lastError`) and let the app re-arm the loop after the next unlock.
        this.logger.info('[BackupMaintenance] Maintenance cycle skipped: the vault is locked')
      } else {
        failure = errorMessage(error)
        this.logger.error(`[BackupMaintenance] Maintenance cycle (${reason}) failed`, error)
      }
    } finally {
      this.running = false
      this.lastRunAt = this.clock.now()
      this.lastResult = Object.freeze(result)
      this.lastError = failure
      this.emit()
    }
  }

  /** Re-arms the daily timer for the next local occurrence, replacing the previous one. */
  private armTimer(): void {
    if (!this.started) return
    this.clearTimer()
    const now = this.clock.now()
    const next = nextMaintenanceOccurrence(now, this.hour, this.minute)
    // The clock has millisecond resolution; keep the delay positive even at the exact boundary.
    const delay = Math.max(1, next - now)
    this.nextRunAt = next
    this.timer = this.clock.setInterval(() => {
      // Re-arm after each fire so the next local 03:00 is recomputed (also correct across DST).
      this.clearTimer()
      this.nextRunAt = null
      this.emit()
      void this.runCycle('scheduled').finally(() => {
        if (this.started) this.armTimer()
      })
    }, delay)
    this.emit()
  }

  private clearTimer(): void {
    if (this.timer === null) return
    this.clock.clearInterval(this.timer)
    this.timer = null
  }

  private emit(): void {
    const state = this.getState()
    if (this.onState) {
      try {
        this.onState(state)
      } catch (error) {
        this.logger.warn('[BackupMaintenance] onState callback failed', error)
      }
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(state)
      } catch (error) {
        this.logger.warn('[BackupMaintenance] State listener failed', error)
      }
    }
  }
}
