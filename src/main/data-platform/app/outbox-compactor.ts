/**
 * Outbox compactor: keeps the local `data_change` outbox bounded.
 *
 * `data_change` is append-only by design (RFC §4.4): every domain write appends one row so a crash
 * either persists the domain write and its change or neither. That is what makes the outbox the
 * single source of truth for unsent local changes, but it also means the table would grow without
 * bound: rows stay `acked` forever, and a device that is offline for a long time accumulates one row
 * per edit of the same entity.
 *
 * This module performs the maintenance that the RFC promises, with two independent, bounded passes:
 *
 * 1. {@link OutboxCompactor.compactPending} folds **superseded `pending` changes**: for every
 *    `(dataset, entity_id)` only the newest `pending` row is kept. The newest payload is the complete
 *    current entity state — an `upsert` carries the whole canonical envelope and a `delete` is the
 *    entity's tombstone — so dropping the older pending rows loses no user data and the next push
 *    still converges to exactly the same server state:
 *    - delete → upsert: the entity exists again; keeping only the upsert is correct (the old delete
 *      no longer describes the final state, and sending it first would only be a transient state the
 *      newer upsert immediately overwrites);
 *    - upsert → delete: the entity is gone; keeping only the tombstone is correct.
 *    Rows in any other state are never candidates. `inflight` rows are referenced by a prepared push
 *    batch (`data_sync_state.open_batch`) and must be replayed verbatim after a crash; `acked` rows
 *    were already accepted by the server and are local history only (pruned by step 2 instead).
 * 2. {@link OutboxCompactor.pruneAcked} deletes `acked` rows older than a reconciliation window
 *    (7 days by default). An `acked` row has already been accepted by the server, so deleting it can
 *    never lose a change: an unsent change is always `pending` or `inflight`. Pruning is bounded per
 *    run so a long-overdue cleanup does not run one huge transaction; the next run continues.
 *
 * Both passes return what they deleted and are safe to call repeatedly. The module is Electron-free
 * and takes its clock/logger as injected ports, so the maintenance policy is testable in plain Node;
 * the scheduling host is `app/outbox-maintenance-job.ts`.
 */
import {
  compactPendingChanges,
  pruneAckedChanges,
  DEFAULT_COMPACT_BATCH_SIZE,
  DEFAULT_PRUNE_BATCH_SIZE,
  type ChangeLogDb
} from '../adapters/local/change-log.ts'

/** Default retention of acknowledged rows: one week (the RFC's reconcile window). */
export const DEFAULT_ACKED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Injected wall clock; only `now()` is needed because scheduling belongs to the job. */
export interface OutboxCompactorClock {
  now(): number
}

/** Minimal logging seam; the app host forwards this to `electron-log`. */
export interface OutboxCompactorLogger {
  info(message: string): void
  warn(message: string, error?: unknown): void
  error(message: string, error?: unknown): void
}

/** Default logger for callers that do not need activity logs (tests, alternate compositions). */
const SILENT_LOGGER: OutboxCompactorLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
}

export interface OutboxCompactorOptions {
  /** The transaction/outbox database handle (the PGlite drizzle instance in production). */
  readonly db: ChangeLogDb
  /** Injected clock, used as the default pruning reference time. */
  readonly clock: OutboxCompactorClock
  /** Activity/failure log sink; omitted means silent. */
  readonly logger?: OutboxCompactorLogger
  /** How long an acknowledged row is kept; defaults to {@link DEFAULT_ACKED_RETENTION_MS}. */
  readonly ackedRetentionMs?: number
  /** Rows one compaction pass may delete; defaults to the adapter's batch bound. */
  readonly compactBatchSize?: number
  /** Rows one pruning pass may delete; defaults to the adapter's batch bound. */
  readonly pruneBatchSize?: number
}

/** Options of {@link OutboxCompactor.pruneAcked}. */
export interface PruneAckedOptions {
  /** Overrides the compactor's default retention window. */
  readonly olderThanMs?: number
  /** Overrides the compactor's default per-run row bound. */
  readonly limit?: number
  /** Overrides the compactor clock for this call (kept deterministic in tests). */
  readonly now?: number
}

/**
 * Counters of one maintenance run.
 *
 * `error` is not part of the RFC's counter pair, but the status DTO needs to report a failed pass:
 * `runMaintenance` never throws, so this is where the failure surfaces. It is `null` when both passes
 * succeeded (including "nothing to do").
 */
export interface OutboxMaintenanceResult {
  /** Superseded `pending` rows deleted by the compaction pass. */
  readonly compacted: number
  /** Acknowledged rows deleted by the pruning pass. */
  readonly pruned: number
  /** English diagnostic of the first failed pass, or `null` when the run succeeded. */
  readonly error: string | null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readIntegerOption(
  value: number | undefined,
  fallback: number,
  name: string,
  min: number
): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`OutboxCompactor ${name} must be a safe integer >= ${min}`)
  }
  return value
}

/**
 * The compactor for one database handle.
 *
 * A compactor is cheap and stateless: the maintenance job builds one per cycle from the currently
 * open database, so a profile switch (which swaps the PGlite instance) is picked up automatically.
 */
export class OutboxCompactor {
  private readonly db: ChangeLogDb
  private readonly clock: OutboxCompactorClock
  private readonly logger: OutboxCompactorLogger
  private readonly ackedRetentionMs: number
  private readonly compactBatchSize: number
  private readonly pruneBatchSize: number

  constructor(options: OutboxCompactorOptions) {
    if (!options || typeof options !== 'object') {
      throw new TypeError('OutboxCompactor requires an options object')
    }
    if (!options.db || typeof options.db.execute !== 'function') {
      throw new TypeError('OutboxCompactor requires a database handle')
    }
    if (!options.clock || typeof options.clock.now !== 'function') {
      throw new TypeError('OutboxCompactor requires a clock')
    }
    this.db = options.db
    this.clock = options.clock
    this.logger = options.logger ?? SILENT_LOGGER
    this.ackedRetentionMs = readIntegerOption(
      options.ackedRetentionMs,
      DEFAULT_ACKED_RETENTION_MS,
      'ackedRetentionMs',
      0
    )
    this.compactBatchSize = readIntegerOption(
      options.compactBatchSize,
      DEFAULT_COMPACT_BATCH_SIZE,
      'compactBatchSize',
      1
    )
    this.pruneBatchSize = readIntegerOption(
      options.pruneBatchSize,
      DEFAULT_PRUNE_BATCH_SIZE,
      'pruneBatchSize',
      1
    )
  }

  /**
   * Folds superseded `pending` changes: keeps only the newest `pending` row per `(dataset,
   * entity_id)` and returns how many rows were deleted.
   *
   * `now` is the run timestamp (epoch milliseconds): changes stamped far in the future by a skewed
   * clock are deferred to a later run instead of being folded against an inconsistent order. At most
   * `compactBatchSize` rows are deleted per call.
   */
  async compactPending(now: number): Promise<number> {
    if (!Number.isSafeInteger(now) || now < 0) {
      throw new RangeError('OutboxCompactor now must be a safe integer >= 0')
    }
    const compacted = await compactPendingChanges(this.db, {
      now,
      limit: this.compactBatchSize
    })
    if (compacted > 0) {
      this.logger.info(`[OutboxCompactor] Folded ${compacted} superseded pending change(s)`)
    }
    return compacted
  }

  /**
   * Deletes `acked` rows older than the retention window and returns how many were deleted.
   *
   * Age is measured from the acknowledgement timestamp, so a row appended long ago but acked recently
   * survives the full window. Bounded by `limit` (default 5000) to keep the transaction short.
   */
  async pruneAcked(options: PruneAckedOptions = {}): Promise<number> {
    const olderThanMs = readIntegerOption(
      options.olderThanMs,
      this.ackedRetentionMs,
      'olderThanMs',
      0
    )
    const limit = readIntegerOption(options.limit, this.pruneBatchSize, 'limit', 1)
    const now = options.now ?? this.clock.now()
    if (!Number.isSafeInteger(now) || now < 0) {
      throw new RangeError('OutboxCompactor now must be a safe integer >= 0')
    }
    const pruned = await pruneAckedChanges(this.db, {
      cutoff: now - olderThanMs,
      limit
    })
    if (pruned > 0) {
      this.logger.info(
        `[OutboxCompactor] Pruned ${pruned} acknowledged change row(s) older than ${olderThanMs} ms`
      )
    }
    return pruned
  }

  /**
   * Runs one maintenance cycle: compact pending changes first, then prune acknowledged rows.
   *
   * Never throws: a failing pass is logged (with the error object, never interpolated) and reported in
   * {@link OutboxMaintenanceResult.error}, while the other pass still runs. The two passes are
   * independent, so one failing never blocks the other.
   */
  async runMaintenance(now: number): Promise<OutboxMaintenanceResult> {
    let compacted = 0
    let pruned = 0
    let error: string | null = null

    try {
      compacted = await this.compactPending(now)
    } catch (cause) {
      error = errorMessage(cause)
      this.logger.error('[OutboxCompactor] Pending compaction failed', cause)
    }

    try {
      pruned = await this.pruneAcked({ now })
    } catch (cause) {
      error ??= errorMessage(cause)
      this.logger.error('[OutboxCompactor] Acknowledged-row pruning failed', cause)
    }

    return { compacted, pruned, error }
  }
}
