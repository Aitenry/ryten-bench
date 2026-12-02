/**
 * Local persistence port used by the sync engine.
 *
 * Two operations must be atomic and are therefore single port calls:
 * - `applyRemote` / `applySnapshot` apply data **and** advance the cursor together;
 * - `beginBatch` / `completeBatch` own the push lifecycle: the exact batch (device sequence and
 *   op ids) is persisted before it is sent, so a crash or a lost acknowledgement replays the same
 *   batch instead of preparing a different one, and the ack/requeue/device-sequence update happens
 *   in one transaction.
 *
 * Implementations must recover `inflight` rows to `pending` on startup. When a batch record is
 * still open the engine replays that exact batch first; if there is none, the recovery is what
 * makes the rows visible again.
 */
import type { DatasetId } from '../../../shared/data-platform/datasets'
import type { PushChange, RemoteChange, SnapshotResult } from './cloud'

export interface SyncState {
  /** Highest server sequence this device has applied. */
  cursor: number
  /** Last push batch number the server accepted for this device. */
  deviceSeq: number
}

export interface PendingChange extends PushChange {
  /** Local outbox sequence, used for diagnostics and stable ordering. */
  localSeq: number
  attempts: number
}

/** A batch persisted before sending; replayed verbatim until it is completed. */
export interface OpenBatch {
  deviceSeq: number
  changes: PushChange[]
}

export interface BatchOutcome {
  deviceSeq: number
  /** Changes that must not be sent again (stored by the server or resolved from it). */
  acked: string[]
  /** Changes that stay in the outbox (deferred or unresolved conflicts). */
  requeued: string[]
}

export interface SyncStore {
  readState(): Promise<SyncState>
  /**
   * Oldest pending changes that are still eligible: only the enabled datasets and only rows below
   * `maxAttempts`, so one permanently failing change cannot starve the rest of the outbox.
   */
  listPending(
    limit: number,
    datasets: readonly DatasetId[],
    maxAttempts: number
  ): Promise<PendingChange[]>
  /** Number of pending rows that reached the attempt cap (reported, never retried silently). */
  countStalled(datasets: readonly DatasetId[], maxAttempts: number): Promise<number>
  /** Atomically persists the batch and marks its rows in flight. */
  beginBatch(batch: OpenBatch): Promise<void>
  /** The batch a previous process prepared but did not complete. */
  readOpenBatch(): Promise<OpenBatch | null>
  /** Atomically acks, requeues, records the device sequence and clears the open batch. */
  completeBatch(outcome: BatchOutcome): Promise<void>
  /** Rebases deferred changes on the account version so the next push can win the LWW race. */
  setBaseCursor(opIds: readonly string[], cursor: number): Promise<void>
  /**
   * Applies changes in order and advances the cursor. Must be idempotent: replaying the same
   * changes after a crash has to leave the same state.
   */
  applyRemote(changes: readonly RemoteChange[], cursor: number): Promise<void>
  /** Replaces the given datasets from an account snapshot, then advances the cursor. */
  applySnapshot(snapshot: SnapshotResult, datasets: readonly DatasetId[]): Promise<void>
  /**
   * Forgets sync progress (cursor and open batch) and returns in-flight rows to the outbox. Used
   * when the user changes the dataset scope: the next pull rebuilds the enabled datasets from a
   * snapshot, which is the only way to avoid losing the history of a dataset that was excluded
   * while the global cursor advanced.
   */
  resetSync(): Promise<void>
}
