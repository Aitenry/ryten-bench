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

/** One entity a pull is about to write, used to look up newer local pending edits. */
export interface PendingEntityRef {
  dataset: DatasetId
  entityId: string
}

/** Key for `pendingHlcs` maps: the pair is unique across datasets and entities. */
export function pendingEntityKey(ref: PendingEntityRef): string {
  return `${ref.dataset}\u0000${ref.entityId}`
}

/**
 * Why a outbox row was pinned as stalled (it reached the attempt cap and is no longer sent).
 *
 * `'payload-too-large'` is the only reason the engine itself can prove before a request: the sealed
 * wire payload exceeds the account server's per-change cap. A row with no reason is a generic poison
 * change (a conflict the dataset's merge policy cannot resolve).
 */
export type ChangeStallReason = 'payload-too-large'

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
  /**
   * Number of pending rows stalled specifically because their payload can never fit the account
   * server's per-change wire cap (a subset of {@link countStalled}).
   */
  countStalledTooLarge(datasets: readonly DatasetId[], maxAttempts: number): Promise<number>
  /**
   * Pins changes as stalled: `attempts` is raised to `maxAttempts` (so the existing
   * {@link listPending} filter never returns them again) and the reason is recorded for the status
   * page. Reuses the attempts/stalled mechanism instead of adding a parallel lifecycle state.
   */
  stallChanges(
    opIds: readonly string[],
    reason: ChangeStallReason,
    maxAttempts: number
  ): Promise<void>
  /**
   * Abandons the persisted open batch without advancing `deviceSeq`: its in-flight rows return to
   * the outbox and `stalledOpIds` are pinned as stalled with `reason`.
   *
   * Used when a batch prepared by an older build (or by a payload that can never fit) contains a
   * change that can never be sent. The batch was never sent, so keeping the device sequence
   * unadvanced preserves the server's dense batch numbering.
   */
  discardOpenBatch(
    stalledOpIds: readonly string[],
    reason: ChangeStallReason,
    maxAttempts: number
  ): Promise<void>
  /**
   * Newest HLC of a local change that has not been acknowledged by the account yet, per entity,
   * keyed by {@link pendingEntityKey}.
   *
   * A pull may hand a device back a change for the same entity that is older than the device's own
   * unpushed edit (its own earlier change, or another device's stale one). Last-writer-wins is
   * decided by HLC, not by arrival order, so those remote changes must not overwrite the local row:
   * the pending edit is the newer writer and will be pushed with a rebased base cursor.
   */
  pendingHlcs(pairs: readonly PendingEntityRef[]): Promise<Map<string, string>>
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
