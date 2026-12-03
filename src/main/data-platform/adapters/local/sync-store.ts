/**
 * PGlite implementation of the sync-store port.
 *
 * The batch lifecycle is delegated to the transactional functions in `change-log.ts`; this class
 * adds the two atomic data operations. Those need a dataset applier because only the domain knows
 * where a remote change lands (documents, todos, messages …); the store owns the transaction and
 * the cursor, the applier owns the row.
 *
 * Both data operations honour the `data_forgotten` tombstone ("remove one synced item"): an inbound
 * upsert — including a snapshot entry — for a forgotten `(dataset, sync_id)` is skipped, so a stale
 * change stream can never resurrect an entity the user purged.
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { PgliteDatabase } from 'drizzle-orm/pglite'
import type * as schema from '../../../database/schema'
import { data_change, data_sync_state } from '../../../database/schema/data-platform.ts'
import type { DatasetId } from '../../../../shared/data-platform/datasets.ts'
import type { RemoteChange, SnapshotResult } from '../../ports/cloud.ts'
import {
  pendingEntityKey,
  type BatchOutcome,
  type ChangeStallReason,
  type OpenBatch,
  type PendingChange,
  type PendingEntityRef,
  type SyncState,
  type SyncStore
} from '../../ports/sync-store.ts'
import {
  beginBatch,
  completeBatch,
  countStalledChanges,
  countStalledTooLargeChanges,
  discardOpenBatch,
  ensureSyncState,
  listPendingForPush,
  readOpenBatch,
  readSyncState,
  resetSyncState,
  stallChanges
} from './change-log.ts'
import { forgottenEntityIds, isEntityForgotten } from './forgotten.ts'

/** The transaction handle passed to a dataset applier. */
type TransactionCallback = Parameters<PgliteDatabase<typeof schema>['transaction']>[0]
export type PgliteTransaction = Parameters<TransactionCallback>[0]

/**
 * Writes one remote entity inside the store's transaction. Implementations must be idempotent:
 * the same change may be applied twice after a crash and must not duplicate rows.
 */
export interface DatasetApplier {
  apply(tx: PgliteTransaction, change: RemoteChange): Promise<void>
  /** Replaces a dataset from a snapshot; called only for enabled datasets. */
  replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void>
}

export interface PgliteSyncStoreOptions {
  stateId: string
  deviceId: string
  applier?: DatasetApplier
  /**
   * Optional hook run after an apply transaction committed (`applyRemote` / `applySnapshot`).
   *
   * Some datasets cannot finish their work inside the transaction: `plugins.state` stores opaque
   * plugin snapshots and delivers them to the plugin afterwards (`app/plugins-state-sync.ts`). The
   * hook is deliberately called **outside** the transaction and its failure never fails the sync.
   */
  onApplied?: () => void | Promise<void>
}

export class PgliteSyncStore implements SyncStore {
  private readonly db: PgliteDatabase<typeof schema>
  private readonly stateId: string
  private readonly deviceId: string
  private readonly applier: DatasetApplier | undefined
  private readonly onApplied: (() => void | Promise<void>) | undefined

  constructor(db: PgliteDatabase<typeof schema>, options: PgliteSyncStoreOptions) {
    this.db = db
    this.stateId = options.stateId
    this.deviceId = options.deviceId
    this.applier = options.applier
    this.onApplied = options.onApplied
  }

  /** Creates the state row and recovers rows left in flight by a previous process. */
  async initialize(): Promise<void> {
    await ensureSyncState(this.db, { id: this.stateId, cursor: 0, deviceId: this.deviceId })
    const state = await readSyncState(this.db, this.stateId)
    // An open batch is replayed by the engine; otherwise in-flight rows are orphans from a crash.
    if (!state?.openBatch) {
      await this.requeueInflight()
    }
  }

  private async requeueInflight(): Promise<void> {
    await this.db
      .update(data_change)
      .set({ state: 'pending', updated_at: sql`now()` })
      .where(eq(data_change.state, 'inflight'))
  }

  async readState(): Promise<SyncState> {
    const state = await readSyncState(this.db, this.stateId)
    if (!state) return { cursor: 0, deviceSeq: 0 }
    return { cursor: state.cursor, deviceSeq: state.deviceSeq }
  }

  async listPending(
    limit: number,
    datasets: readonly DatasetId[],
    maxAttempts: number
  ): Promise<PendingChange[]> {
    const rows = await listPendingForPush(this.db, { datasets, limit, maxAttempts })
    return rows.map((row) => ({
      opId: row.opId,
      dataset: row.dataset,
      entityId: row.entityId,
      op: row.op,
      baseCursor: row.baseCursor,
      hlc: row.hlc,
      payload: row.payload,
      payloadHash: row.payloadHash,
      localSeq: row.seq,
      attempts: row.attempts
    }))
  }

  countStalled(datasets: readonly DatasetId[], maxAttempts: number): Promise<number> {
    return countStalledChanges(this.db, { datasets, maxAttempts })
  }

  countStalledTooLarge(datasets: readonly DatasetId[], maxAttempts: number): Promise<number> {
    return countStalledTooLargeChanges(this.db, { datasets, maxAttempts })
  }

  stallChanges(
    opIds: readonly string[],
    reason: ChangeStallReason,
    maxAttempts: number
  ): Promise<void> {
    return stallChanges(this.db, opIds, reason, maxAttempts)
  }

  discardOpenBatch(
    stalledOpIds: readonly string[],
    reason: ChangeStallReason,
    maxAttempts: number
  ): Promise<void> {
    return discardOpenBatch(this.db, this.stateId, stalledOpIds, reason, maxAttempts)
  }

  async pendingHlcs(pairs: readonly PendingEntityRef[]): Promise<Map<string, string>> {
    const result = new Map<string, string>()
    if (pairs.length === 0) return result
    // One query for the whole pull page: only unacknowledged rows matter, and the outbox is
    // bounded by the number of entities rather than by the number of edits (the compactor folds
    // superseded rows), so this stays small.
    const datasets = [...new Set(pairs.map((pair) => pair.dataset))]
    const wanted = new Set(pairs.map((pair) => pendingEntityKey(pair)))
    const rows = await this.db
      .select({
        dataset: data_change.dataset,
        entityId: data_change.entity_id,
        hlc: data_change.hlc,
        seq: data_change.seq
      })
      .from(data_change)
      .where(
        and(
          inArray(data_change.dataset, datasets),
          inArray(data_change.state, ['pending', 'inflight'])
        )
      )
      .orderBy(data_change.seq)
    for (const row of rows) {
      const key = pendingEntityKey({ dataset: row.dataset as DatasetId, entityId: row.entityId })
      if (!wanted.has(key)) continue
      // Rows are ordered by seq, so the last write for an entity is its newest pending change.
      result.set(key, row.hlc)
    }
    return result
  }

  beginBatch(batch: OpenBatch): Promise<void> {
    return beginBatch(this.db, this.stateId, batch)
  }

  readOpenBatch(): Promise<OpenBatch | null> {
    return readOpenBatch(this.db, this.stateId)
  }

  completeBatch(outcome: BatchOutcome): Promise<void> {
    return completeBatch(this.db, this.stateId, outcome)
  }

  async setBaseCursor(opIds: readonly string[], cursor: number): Promise<void> {
    if (opIds.length === 0) return
    await this.db
      .update(data_change)
      .set({ base_cursor: cursor, updated_at: sql`now()` })
      .where(inArray(data_change.op_id, [...opIds]))
  }

  async applyRemote(changes: readonly RemoteChange[], cursor: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const change of changes) {
        // A forgotten entity must never be resurrected by a pull. Deletes still flow through: they
        // only remove local traces (a later tombstone of an old change stream is harmless).
        if (
          change.op === 'upsert' &&
          (await isEntityForgotten(tx, change.dataset, change.entityId))
        ) {
          continue
        }
        await this.writeViaApplier(tx, change)
      }
      await tx
        .update(data_sync_state)
        .set({ cursor, updated_at: sql`now()` })
        .where(eq(data_sync_state.id, this.stateId))
    })
    await this.notifyApplied()
  }

  async applySnapshot(snapshot: SnapshotResult, datasets: readonly DatasetId[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const dataset of datasets) {
        // Snapshot entries are upserts; drop the forgotten ones before the applier can recreate
        // them (a snapshot is the fallback path after a retention gap, so it must obey the same
        // tombstone as the incremental pull).
        const forgotten = await forgottenEntityIds(tx, dataset)
        const entities = (snapshot.entities[dataset] ?? []).filter(
          (entity) => !forgotten.has(entity.entityId)
        )
        await this.replaceViaApplier(tx, dataset, entities)
      }
      await tx
        .update(data_sync_state)
        .set({ cursor: snapshot.cursor, updated_at: sql`now()` })
        .where(eq(data_sync_state.id, this.stateId))
    })
    await this.notifyApplied()
  }

  resetSync(): Promise<void> {
    return resetSyncState(this.db, this.stateId)
  }

  private requireApplier(): DatasetApplier {
    if (!this.applier) {
      throw new Error('No dataset applier is registered; remote changes cannot be applied')
    }
    return this.applier
  }

  /**
   * Runs the post-apply hook after a commit. Effect delivery is not part of the sync transaction: a
   * failure is swallowed because the next pull/plugin event retries it and the transaction already
   * committed the store of record.
   */
  private async notifyApplied(): Promise<void> {
    if (this.onApplied === undefined) return
    try {
      await this.onApplied()
    } catch {
      // The pending row stays pending; the next trigger retries the delivery.
    }
  }

  private writeViaApplier(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    return this.requireApplier().apply(tx, change)
  }

  private replaceViaApplier(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    return this.requireApplier().replace(tx, dataset, entities)
  }
}
