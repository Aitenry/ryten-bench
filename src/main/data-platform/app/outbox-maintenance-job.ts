/**
 * Background host of the local outbox maintenance (compaction + acknowledged-row pruning).
 *
 * The outbox is plaintext local data that exists in **both** editions, so this job is armed by the
 * main composition once the database is open — not per vault unlock, and deliberately not gated on
 * signing in. In a pristine build nothing records changes, so every pass simply finds nothing to do;
 * that is harmless and keeps the two editions on one code path.
 *
 * The job owns the real `setInterval` (unref'd, so a pending tick never keeps the process alive) and
 * is single-flight: a trigger that arrives while a pass is running joins it instead of queueing a
 * second one. `start`/`stop` are idempotent. The actual policy lives in the Electron-free
 * {@link OutboxCompactor}; this module only schedules it and exposes the status the Data Platform page
 * reads through the sync-status DTO.
 *
 * The class is injectable (clock/logger/database resolver/runner factory) so the scheduling behaviour
 * is tested in plain Node without Electron; the module-level `startOutboxMaintenance()` helpers are
 * the app-level singleton used by the composition root (`src/main/ipc/data-platform.ts`).
 */
import type { ChangeLogDb } from '../adapters/local/change-log.ts'
import {
  DEFAULT_ACKED_RETENTION_MS,
  OutboxCompactor,
  type OutboxCompactorLogger,
  type OutboxMaintenanceResult
} from './outbox-compactor.ts'

/** Log tag shared by every outbox-maintenance line, matching the `[module]` convention. */
export const OUTBOX_MAINTENANCE_LOG_TAG = '[DataPlatformOutboxMaintenance]'

/**
 * Default cadence: one hour.
 *
 * Compaction only needs to keep the outbox from growing across long offline periods, and pruning is
 * bounded per run (5000 rows), so an hourly tick drains a week of acknowledgements comfortably while
 * staying far cheaper than a per-write or per-cycle pass.
 */
export const DEFAULT_OUTBOX_MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000

/** Timers and the wall clock, injected so the schedule is testable with a fake clock. */
export interface OutboxMaintenanceClock {
  /** Registers a repeating callback; returns an opaque handle for `clearInterval`. */
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
  /** Current epoch milliseconds (used for `lastRunAt` / `nextRunAt` and the pruning cutoff). */
  now(): number
}

/** Real Node timers for the running app; unref'd so maintenance never pins the process. */
export const systemOutboxMaintenanceClock: OutboxMaintenanceClock = {
  setInterval(callback: () => void, ms: number): unknown {
    const timer = setInterval(callback, ms)
    timer.unref?.()
    return timer
  },
  clearInterval(handle: unknown): void {
    clearInterval(handle as NodeJS.Timeout)
  },
  now(): number {
    return Date.now()
  }
}

/** Status snapshot for the Data Platform page (mirrored by the `syncStatus` DTO). */
export interface OutboxMaintenanceState {
  /** Epoch milliseconds of the last finished cycle (success or failure); `null` before the first. */
  readonly lastRunAt: number | null
  /** Epoch milliseconds of the next scheduled cycle; `null` while stopped. */
  readonly nextRunAt: number | null
  /** Superseded pending rows folded by the last finished cycle. */
  readonly lastCompacted: number
  /** Acknowledged rows pruned by the last finished cycle. */
  readonly lastPruned: number
  /** English diagnostic of the last failed pass, or `null` when it succeeded (or is still running). */
  readonly lastError: string | null
}

/** Log sink used by the job; same port as the compactor (the app host forwards `electron-log`). */
export type OutboxMaintenanceLogger = OutboxCompactorLogger

/** Minimal runner seam; `OutboxCompactor` satisfies it and tests can inject a controllable fake. */
export interface OutboxMaintenanceRunner {
  runMaintenance(now: number): Promise<OutboxMaintenanceResult>
}

export interface OutboxMaintenanceJobOptions {
  /**
   * Resolves the currently open outbox database, or `null` while it is unavailable (startup gate,
   * profile switch). A `null` reading quietly skips the tick; the next tick retries.
   */
  readonly resolveDb: () => Promise<ChangeLogDb | null>
  /** Timers/clock; defaults to the real unref'd Node timers. */
  readonly clock?: OutboxMaintenanceClock
  /** Activity/failure log sink; defaults to silent. The app host passes `electron-log`. */
  readonly logger?: OutboxCompactorLogger
  /** Cadence between cycles; defaults to {@link DEFAULT_OUTBOX_MAINTENANCE_INTERVAL_MS}. */
  readonly intervalMs?: number
  /** Retained acknowledgement window; defaults to the compactor's 7 days. */
  readonly ackedRetentionMs?: number
  /** Per-run compaction bound; defaults to the compactor's bound. */
  readonly compactBatchSize?: number
  /** Per-run pruning bound; defaults to the compactor's bound. */
  readonly pruneBatchSize?: number
  /** Builds the runner for one cycle; defaults to a real {@link OutboxCompactor}. */
  readonly createRunner?: (db: ChangeLogDb) => OutboxMaintenanceRunner
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readInterval(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError('OutboxMaintenanceJob intervalMs must be a safe integer >= 1')
  }
  return value
}

/** Why a cycle was triggered; recorded in the log only. */
type OutboxMaintenanceRunReason = 'startup' | 'scheduled' | 'manual'

export class OutboxMaintenanceJob {
  private readonly resolveDb: () => Promise<ChangeLogDb | null>
  private readonly clock: OutboxMaintenanceClock
  private readonly logger: OutboxCompactorLogger
  private readonly intervalMs: number
  private readonly createRunner: (db: ChangeLogDb) => OutboxMaintenanceRunner

  private started = false
  private timer: unknown = null
  private nextRunAt: number | null = null
  private lastRunAt: number | null = null
  private lastCompacted = 0
  private lastPruned = 0
  private lastError: string | null = null
  private inFlight: Promise<void> | null = null

  constructor(options: OutboxMaintenanceJobOptions) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('OutboxMaintenanceJob requires an options object')
    }
    if (typeof options.resolveDb !== 'function') {
      throw new TypeError('OutboxMaintenanceJob requires a resolveDb function')
    }
    const clock = options.clock ?? systemOutboxMaintenanceClock
    if (typeof clock.now !== 'function' || typeof clock.setInterval !== 'function') {
      throw new TypeError('OutboxMaintenanceJob requires a clock')
    }
    this.resolveDb = options.resolveDb
    this.clock = clock
    this.logger = options.logger ?? {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined
    }
    this.intervalMs = readInterval(options.intervalMs, DEFAULT_OUTBOX_MAINTENANCE_INTERVAL_MS)
    const ackedRetentionMs = options.ackedRetentionMs ?? DEFAULT_ACKED_RETENTION_MS
    this.createRunner =
      options.createRunner ??
      ((db) =>
        new OutboxCompactor({
          db,
          clock: this.clock,
          logger: this.logger,
          ackedRetentionMs,
          compactBatchSize: options.compactBatchSize,
          pruneBatchSize: options.pruneBatchSize
        }))
  }

  /**
   * Starts the loop: one immediate cycle (fire-and-forget, so startup never waits for maintenance)
   * followed by a periodic tick every `intervalMs`. Idempotent while started.
   */
  start(): void {
    if (this.started) return
    this.started = true
    this.armTimer()
    void this.runCycle('startup')
  }

  /**
   * Stops scheduling and waits for an in-flight cycle, so a shutdown/profile switch never leaves a
   * maintenance pass running against a database that is about to be closed. Idempotent; the job can be
   * started again afterwards.
   */
  async stop(): Promise<void> {
    this.started = false
    this.clearTimer()
    this.nextRunAt = null
    const inFlight = this.inFlight
    if (inFlight) await inFlight
  }

  /** Current status for the sync-status DTO; timestamps are epoch milliseconds. */
  getState(): OutboxMaintenanceState {
    return {
      lastRunAt: this.lastRunAt,
      nextRunAt: this.nextRunAt,
      lastCompacted: this.lastCompacted,
      lastPruned: this.lastPruned,
      lastError: this.lastError
    }
  }

  /**
   * Runs one cycle now (for tests and a future manual action) and resolves with the post-run state.
   * Joins an already running cycle instead of starting a second one.
   */
  async runNow(): Promise<OutboxMaintenanceState> {
    await this.runCycle('manual')
    return this.getState()
  }

  /** Resolves once no cycle is executing (useful for tests and shutdown). */
  async whenIdle(): Promise<void> {
    await this.inFlight
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  private runCycle(reason: OutboxMaintenanceRunReason): Promise<void> {
    if (this.inFlight !== null) return this.inFlight
    const task = this.executeCycle(reason).finally(() => {
      if (this.inFlight === task) this.inFlight = null
    })
    this.inFlight = task
    return task
  }

  /**
   * One cycle: resolve the database, run the compactor, record the counters. A `null` database means
   * "not available right now" (startup gate / profile switch) and is a quiet skip, not a failure.
   * Any other failure is logged and reported in `lastError`; this promise never rejects.
   */
  private async executeCycle(reason: OutboxMaintenanceRunReason): Promise<void> {
    const now = this.clock.now()
    let db: ChangeLogDb | null
    try {
      db = await this.resolveDb()
    } catch (error) {
      this.finishCycle(0, 0, errorMessage(error))
      this.logger.error(
        `${OUTBOX_MAINTENANCE_LOG_TAG} Could not resolve the outbox database`,
        error
      )
      return
    }
    if (db === null) return

    let compacted = 0
    let pruned = 0
    let failure: string | null = null
    try {
      const result = await this.createRunner(db).runMaintenance(now)
      compacted = result.compacted
      pruned = result.pruned
      failure = result.error
      if (failure === null && (compacted > 0 || pruned > 0)) {
        this.logger.info(
          `${OUTBOX_MAINTENANCE_LOG_TAG} Maintenance cycle (${reason}) folded ${compacted} and pruned ${pruned} change row(s)`
        )
      }
    } catch (error) {
      // Defensive: OutboxCompactor.runMaintenance already catches its own failures.
      failure = errorMessage(error)
      this.logger.error(`${OUTBOX_MAINTENANCE_LOG_TAG} Maintenance cycle (${reason}) failed`, error)
    }
    this.finishCycle(compacted, pruned, failure)
  }

  private finishCycle(compacted: number, pruned: number, failure: string | null): void {
    this.lastRunAt = this.clock.now()
    this.lastCompacted = compacted
    this.lastPruned = pruned
    this.lastError = failure
  }

  /** Re-arms the periodic tick; the state exposes the next due time for the status page. */
  private armTimer(): void {
    if (!this.started) return
    this.clearTimer()
    const now = this.clock.now()
    this.nextRunAt = now + this.intervalMs
    this.timer = this.clock.setInterval(() => {
      if (!this.started) return
      this.nextRunAt = this.clock.now() + this.intervalMs
      void this.runCycle('scheduled')
    }, this.intervalMs)
  }

  private clearTimer(): void {
    if (this.timer === null) return
    this.clock.clearInterval(this.timer)
    this.timer = null
  }
}

// ---------------------------------------------------------------------------------------------
// App-level singleton
//
// The composition root (`src/main/ipc/data-platform.ts`) starts this once the database is open and
// injects the real clock/logger and the database resolver. Keeping the singleton here matches the
// backup maintenance host, so the IPC layer only forwards state instead of owning timers.
// ---------------------------------------------------------------------------------------------

let current: OutboxMaintenanceJob | null = null

/** Whether the maintenance loop currently owns the schedule. */
export function isOutboxMaintenanceRunning(): boolean {
  return current !== null
}

/**
 * Starts the singleton job (idempotent). Returns the post-start state; the immediate cycle continues
 * in the background and its result is observable through {@link getOutboxMaintenanceState}.
 */
export function startOutboxMaintenance(
  options: OutboxMaintenanceJobOptions
): OutboxMaintenanceState {
  if (current !== null) return current.getState()
  const job = new OutboxMaintenanceJob(options)
  current = job
  job.start()
  return job.getState()
}

/** Stops the singleton job and waits for an in-flight cycle; safe to call when not running. */
export async function stopOutboxMaintenance(): Promise<void> {
  const job = current
  current = null
  if (job === null) return
  await job.stop()
}

/** Current state for the sync-status DTO, or `null` while the job is not scheduled. */
export function getOutboxMaintenanceState(): OutboxMaintenanceState | null {
  return current === null ? null : current.getState()
}

/** Runs one cycle on demand; resolves `null` when the job is not scheduled. */
export async function runOutboxMaintenanceNow(): Promise<OutboxMaintenanceState | null> {
  if (current === null) return null
  return current.runNow()
}
