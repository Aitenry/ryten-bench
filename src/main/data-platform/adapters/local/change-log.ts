/**
 * Local change-log adapter (transactional outbox) over the `data_change` table.
 *
 * The functions take a narrow structural database handle so the same calls work inside a domain
 * transaction (the recorder appends in the transaction that wrote the entity) and from the sync
 * engine (which drains the outbox outside any domain transaction).
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { PgliteDatabase } from 'drizzle-orm/pglite'
import type * as schema from '../../../database/schema'
import { data_change, data_sync_state } from '../../../database/schema/data-platform.ts'
import type { ChangeRecord } from '../../domain/change'
import type { ChangeStallReason, OpenBatch } from '../../ports/sync-store'

/** Drizzle instance or transaction: both expose the same query builders the adapter uses. */
export type ChangeLogDb = Pick<
  PgliteDatabase<typeof schema>,
  'insert' | 'select' | 'update' | 'delete' | 'execute'
>

export interface StoredChange extends ChangeRecord {
  seq: number
  state: 'pending' | 'inflight' | 'acked'
  attempts: number
  /** Why the row is stalled (`null` while it is still eligible or for a generic poison change). */
  stallReason: ChangeStallReason | null
}

function toRecord(row: typeof data_change.$inferSelect): StoredChange {
  return {
    seq: row.seq,
    opId: row.op_id,
    dataset: row.dataset as StoredChange['dataset'],
    entityId: row.entity_id,
    op: row.op as StoredChange['op'],
    baseCursor: row.base_cursor,
    hlc: row.hlc,
    payload: row.payload,
    payloadHash: row.payload_hash,
    state: row.state as StoredChange['state'],
    attempts: row.attempts,
    stallReason: (row.stall_reason as ChangeStallReason | null) ?? null
  }
}

/**
 * Appends a change. Re-appending the same `op_id` is a no-op, which makes the recorder safe to
 * replay after a crash between the domain write and the outbox write.
 */
export async function appendChange(db: ChangeLogDb, change: ChangeRecord): Promise<void> {
  await db
    .insert(data_change)
    .values({
      op_id: change.opId,
      dataset: change.dataset,
      entity_id: change.entityId,
      op: change.op,
      base_cursor: change.baseCursor,
      hlc: change.hlc,
      payload: change.payload,
      payload_hash: change.payloadHash
    })
    .onConflictDoNothing({ target: data_change.op_id })
}

/** Oldest pending changes first; `limit` bounds the push batch. */
export async function listPendingChanges(
  db: ChangeLogDb,
  options: { limit: number; datasets?: readonly string[] }
): Promise<StoredChange[]> {
  const limit = Math.max(1, Math.min(options.limit, 1000))
  const filters = [eq(data_change.state, 'pending')]
  if (options.datasets && options.datasets.length > 0) {
    filters.push(inArray(data_change.dataset, [...options.datasets]))
  }
  const rows = await db
    .select()
    .from(data_change)
    .where(and(...filters))
    .orderBy(asc(data_change.seq))
    .limit(limit)
  return rows.map(toRecord)
}

/** Marks pending changes as in flight (a push was attempted for them). */
export async function markChangesInflight(
  db: ChangeLogDb,
  opIds: readonly string[]
): Promise<void> {
  if (opIds.length === 0) return
  await db
    .update(data_change)
    .set({
      state: 'inflight',
      attempts: sql`${data_change.attempts} + 1`,
      updated_at: sql`now()`
    })
    .where(and(eq(data_change.state, 'pending'), inArray(data_change.op_id, [...opIds])))
}

/** Marks changes as acknowledged by the server; the only state the compactor may prune. */
export async function ackChanges(db: ChangeLogDb, opIds: readonly string[]): Promise<void> {
  if (opIds.length === 0) return
  await db
    .update(data_change)
    .set({ state: 'acked', updated_at: sql`now()` })
    .where(inArray(data_change.op_id, [...opIds]))
}

/** Returns in-flight changes to the pending queue after a failed or interrupted push. */
export async function requeueChanges(db: ChangeLogDb, opIds: readonly string[]): Promise<void> {
  if (opIds.length === 0) return
  await db
    .update(data_change)
    .set({ state: 'pending', updated_at: sql`now()` })
    .where(inArray(data_change.op_id, [...opIds]))
}

/** Returns every in-flight change to pending (startup recovery after a crash or forced quit). */
export async function requeueAllInflight(db: ChangeLogDb): Promise<number> {
  const rows = await db
    .update(data_change)
    .set({ state: 'pending', updated_at: sql`now()` })
    .where(eq(data_change.state, 'inflight'))
    .returning({ seq: data_change.seq })
  return rows.length
}

export interface OutboxSummaryRow {
  dataset: string
  pending: number
  inflight: number
  acked: number
}

/** Counts per dataset and state, for the sync status UI. */
export async function outboxSummary(db: ChangeLogDb): Promise<OutboxSummaryRow[]> {
  const rows = await db
    .select({
      dataset: data_change.dataset,
      state: data_change.state,
      count: sql<number>`count(*)::int`
    })
    .from(data_change)
    .groupBy(data_change.dataset, data_change.state)
  const byDataset = new Map<string, OutboxSummaryRow>()
  for (const row of rows) {
    const entry =
      byDataset.get(row.dataset) ??
      ({ dataset: row.dataset, pending: 0, inflight: 0, acked: 0 } satisfies OutboxSummaryRow)
    if (row.state === 'pending' || row.state === 'inflight' || row.state === 'acked') {
      entry[row.state] = row.count
    }
    byDataset.set(row.dataset, entry)
  }
  return [...byDataset.values()].sort((a, b) => a.dataset.localeCompare(b.dataset))
}

export interface SyncStateRow {
  id: string
  cursor: number
  deviceSeq: number
  deviceId: string
  openBatch: OpenBatch | null
}

/** Reads the synchronisation state row, or `null` when the account has never synced. */
export async function readSyncState(db: ChangeLogDb, id: string): Promise<SyncStateRow | null> {
  const rows = await db.select().from(data_sync_state).where(eq(data_sync_state.id, id)).limit(1)
  const row = rows[0]
  if (!row) return null
  return {
    id: row.id,
    cursor: row.cursor,
    deviceSeq: row.device_seq,
    deviceId: row.device_id,
    openBatch: (row.open_batch as OpenBatch | null) ?? null
  }
}

/** Inserts the state row once; later calls do not overwrite an existing cursor. */
export interface SyncStateInit {
  id: string
  cursor: number
  deviceId: string
}

export async function ensureSyncState(
  db: ChangeLogDb,
  state: SyncStateInit
): Promise<SyncStateRow> {
  await db
    .insert(data_sync_state)
    .values({ id: state.id, cursor: state.cursor, device_id: state.deviceId })
    .onConflictDoNothing({ target: data_sync_state.id })
  const stored = await readSyncState(db, state.id)
  return stored ?? { ...state, deviceSeq: 0, openBatch: null }
}

/** Advances the cursor; the caller must have committed every change up to this point. */
export async function setCursor(db: ChangeLogDb, id: string, cursor: number): Promise<void> {
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error(`Invalid cursor: ${cursor}`)
  const updated = await db
    .update(data_sync_state)
    .set({ cursor, updated_at: sql`now()` })
    .where(eq(data_sync_state.id, id))
    .returning({ id: data_sync_state.id })
  if (updated.length === 0) {
    throw new Error(`Sync state ${id} does not exist; call ensureSyncState first`)
  }
}

// ---------------------------------------------------------------------------------------------
// Push batch lifecycle
//
// A batch is written to `data_sync_state.open_batch` and its rows are marked in flight in one
// transaction, and completion acks/requeues/records the device sequence in one transaction. This is
// what makes a crash replay the exact batch instead of preparing a different one.
// ---------------------------------------------------------------------------------------------

export async function beginBatch(
  db: PgliteDatabase<typeof schema>,
  stateId: string,
  batch: OpenBatch
): Promise<void> {
  const opIds = batch.changes.map((change) => change.opId)
  if (opIds.length === 0) throw new Error('A push batch must contain at least one change')
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(data_change)
      .set({
        state: 'inflight',
        attempts: sql`${data_change.attempts} + 1`,
        updated_at: sql`now()`
      })
      .where(and(eq(data_change.state, 'pending'), inArray(data_change.op_id, opIds)))
      .returning({ opId: data_change.op_id })
    if (updated.length !== opIds.length) {
      throw new Error(
        `Push batch is stale: expected ${opIds.length} pending changes, found ${updated.length}`
      )
    }
    const stateUpdated = await tx
      .update(data_sync_state)
      .set({ open_batch: batch, updated_at: sql`now()` })
      .where(eq(data_sync_state.id, stateId))
      .returning({ id: data_sync_state.id })
    if (stateUpdated.length === 0) {
      throw new Error(`Sync state ${stateId} does not exist; call ensureSyncState first`)
    }
  })
}

export async function readOpenBatch(db: ChangeLogDb, stateId: string): Promise<OpenBatch | null> {
  const state = await readSyncState(db, stateId)
  return state?.openBatch ?? null
}

/** Atomically acks, requeues, records the device sequence and clears the open batch. */
export async function completeBatch(
  db: PgliteDatabase<typeof schema>,
  stateId: string,
  outcome: { deviceSeq: number; acked: readonly string[]; requeued: readonly string[] }
): Promise<void> {
  const acked = [...outcome.acked]
  const requeued = [...outcome.requeued]
  await db.transaction(async (tx) => {
    if (acked.length > 0) {
      await tx
        .update(data_change)
        .set({ state: 'acked', updated_at: sql`now()` })
        .where(inArray(data_change.op_id, acked))
    }
    if (requeued.length > 0) {
      await tx
        .update(data_change)
        .set({ state: 'pending', updated_at: sql`now()` })
        .where(inArray(data_change.op_id, requeued))
    }
    const updated = await tx
      .update(data_sync_state)
      .set({
        device_seq: sql`greatest(${data_sync_state.device_seq}, ${outcome.deviceSeq})`,
        open_batch: null,
        updated_at: sql`now()`
      })
      .where(eq(data_sync_state.id, stateId))
      .returning({ id: data_sync_state.id })
    if (updated.length === 0) {
      throw new Error(`Sync state ${stateId} does not exist; call ensureSyncState first`)
    }
  })
}

/** Pending changes eligible for a push: enabled datasets, below the attempt cap. */
export async function listPendingForPush(
  db: ChangeLogDb,
  options: {
    datasets: readonly string[]
    limit: number
    maxAttempts: number
  }
): Promise<StoredChange[]> {
  if (options.datasets.length === 0) return []
  const rows = await db
    .select()
    .from(data_change)
    .where(
      and(
        eq(data_change.state, 'pending'),
        inArray(data_change.dataset, [...options.datasets]),
        sql`${data_change.attempts} < ${options.maxAttempts}`
      )
    )
    .orderBy(asc(data_change.seq))
    .limit(Math.max(1, Math.min(options.limit, 1000)))
  return rows.map(toRecord)
}

export async function countStalledChanges(
  db: ChangeLogDb,
  options: { datasets: readonly string[]; maxAttempts: number }
): Promise<number> {
  if (options.datasets.length === 0) return 0
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(data_change)
    .where(
      and(
        eq(data_change.state, 'pending'),
        inArray(data_change.dataset, [...options.datasets]),
        sql`${data_change.attempts} >= ${options.maxAttempts}`
      )
    )
  return rows[0]?.count ?? 0
}

/**
 * Counts stalled rows whose recorded reason is `payload-too-large`.
 *
 * A subset of {@link countStalledChanges}: the status page reports the generic stalled count plus
 * this specific explanation, so the user learns the change is too large to sync rather than just
 * "stuck".
 */
export async function countStalledTooLargeChanges(
  db: ChangeLogDb,
  options: { datasets: readonly string[]; maxAttempts: number }
): Promise<number> {
  if (options.datasets.length === 0) return 0
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(data_change)
    .where(
      and(
        eq(data_change.state, 'pending'),
        inArray(data_change.dataset, [...options.datasets]),
        sql`${data_change.attempts} >= ${options.maxAttempts}`,
        eq(data_change.stall_reason, 'payload-too-large')
      )
    )
  return rows[0]?.count ?? 0
}

/**
 * Pins changes as stalled: `attempts` is raised to the cap and the reason is recorded.
 *
 * Reuses the attempts/stalled mechanism instead of introducing a new lifecycle state: the existing
 * `listPendingForPush` filter (`attempts < maxAttempts`) stops selecting the row automatically, and
 * `countStalledChanges` keeps counting it. Only pending/in-flight rows are touched; an already
 * acknowledged row is history and must not be rewritten.
 */
export async function stallChanges(
  db: ChangeLogDb,
  opIds: readonly string[],
  reason: ChangeStallReason,
  maxAttempts: number
): Promise<void> {
  if (opIds.length === 0) return
  await db
    .update(data_change)
    .set({
      state: 'pending',
      attempts: sql`greatest(${data_change.attempts}, ${maxAttempts})`,
      stall_reason: reason,
      updated_at: sql`now()`
    })
    .where(
      and(
        inArray(data_change.op_id, [...opIds]),
        inArray(data_change.state, ['pending', 'inflight'])
      )
    )
}

/**
 * Abandons the persisted open batch: in-flight rows return to the outbox and `stalledOpIds` are
 * pinned as stalled.
 *
 * The batch was never accepted by the server, so `device_seq` is deliberately **not** advanced —
 * the next batch reuses the same sequence and the server's dense numbering stays intact.
 */
export async function discardOpenBatch(
  db: PgliteDatabase<typeof schema>,
  stateId: string,
  stalledOpIds: readonly string[],
  reason: ChangeStallReason,
  maxAttempts: number
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(data_change)
      .set({ state: 'pending', updated_at: sql`now()` })
      .where(eq(data_change.state, 'inflight'))
    if (stalledOpIds.length > 0) {
      await tx
        .update(data_change)
        .set({
          attempts: sql`greatest(${data_change.attempts}, ${maxAttempts})`,
          stall_reason: reason,
          updated_at: sql`now()`
        })
        .where(and(inArray(data_change.op_id, [...stalledOpIds]), eq(data_change.state, 'pending')))
    }
    const updated = await tx
      .update(data_sync_state)
      .set({ open_batch: null, updated_at: sql`now()` })
      .where(eq(data_sync_state.id, stateId))
      .returning({ id: data_sync_state.id })
    if (updated.length === 0) {
      throw new Error(`Sync state ${stateId} does not exist; call ensureSyncState first`)
    }
  })
}

/** Forgets sync progress; in-flight rows return to the outbox. */
export async function resetSyncState(
  db: PgliteDatabase<typeof schema>,
  stateId: string
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(data_change)
      .set({ state: 'pending', updated_at: sql`now()` })
      .where(eq(data_change.state, 'inflight'))
    await tx
      .update(data_sync_state)
      .set({ cursor: 0, device_seq: 0, open_batch: null, updated_at: sql`now()` })
      .where(eq(data_sync_state.id, stateId))
  })
}

// ---------------------------------------------------------------------------------------------
// Outbox compaction and acknowledged-row pruning
//
// The outbox is append-only for correctness, but it does not have to grow forever:
//
// - A `pending` change is superseded by a newer `pending` change of the same `(dataset, entity_id)`:
//   the newer payload is the complete current entity state (an upsert carries the full envelope, a
//   delete is its tombstone), so folding the older rows away loses no user data and keeps the next
//   push correct. Rows in every other state are never candidates: `inflight` means a prepared push
//   batch references the row, and `acked` means the server already accepted it.
// - An `acked` row only serves as local history after the server confirmed its `op_id`, so it can be
//   deleted once it is older than the reconciliation window. Pruning it can never lose a change: an
//   unsent change is `pending`/`inflight`, never `acked`.
//
// Both operations are one SQL statement each, so a crash cannot leave a half-folded entity, and both
// are bounded per call to keep the write transaction short. The periodic maintenance job in
// `app/outbox-maintenance-job.ts` picks up the remainder on its next tick.
// ---------------------------------------------------------------------------------------------

/** Rows one compaction statement may delete; the next maintenance run folds the remainder. */
export const DEFAULT_COMPACT_BATCH_SIZE = 10_000

/** Rows one pruning statement may delete, so a long-overdue clean-up stays transactional. */
export const DEFAULT_PRUNE_BATCH_SIZE = 5_000

/**
 * Slack (milliseconds) added to the compaction horizon.
 *
 * The horizon is compared against `created_at`, which the database stamps from its own clock, while
 * the run timestamp comes from the injected clock (a separate reading of the same wall clock). A row
 * must never escape compaction forever because it looks a few milliseconds "newer than now", so a
 * generous slack absorbs that skew; only a row stamped far in the future is deferred to a later run.
 */
const COMPACTION_HORIZON_SLACK_MS = 60_000

export interface CompactPendingOptions {
  /**
   * Run timestamp (epoch milliseconds). Only changes created at or before it are folded; a row
   * stamped far in the future (a skewed clock) waits for a later run instead of confusing the order.
   */
  now: number
  /** Maximum rows deleted by this call; defaults to {@link DEFAULT_COMPACT_BATCH_SIZE}. */
  limit?: number
}

export interface PruneAckedOptions {
  /** Delete acknowledged rows last updated at or before this epoch-millisecond timestamp. */
  cutoff: number
  /** Maximum rows deleted by this call; defaults to {@link DEFAULT_PRUNE_BATCH_SIZE}. */
  limit?: number
}

function requireSafeInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new RangeError(`${name} must be a safe integer`)
  }
  return value
}

function boundedLimit(value: number | undefined, fallback: number, name: string): number {
  const limit = requireSafeInteger(value ?? fallback, name)
  if (limit < 1) throw new RangeError(`${name} must be at least 1`)
  return limit
}

/**
 * Deletes every `pending` change superseded by a newer `pending` change of the same
 * `(dataset, entity_id)`, keeping the newest row verbatim (its `op_id`, HLC and base cursor).
 *
 * The fold is deliberately limited to the `pending` state:
 * - a delete followed by an upsert keeps the upsert: the entity exists again, so the older delete no
 *   longer describes its final state;
 * - an upsert followed by a delete keeps the delete: the tombstone is the final state;
 * - `inflight` rows are never candidates, because a prepared push batch holds their `op_id`s;
 * - `acked` rows are never candidates, because the server already accepted them (local history).
 *
 * The `ranked` window ignores the safety horizon for winner selection: a future-dated row still wins
 * over older rows, it is just not itself deleted here.
 *
 * Returns the number of deleted rows (bounded by `options.limit`).
 */
export async function compactPendingChanges(
  db: ChangeLogDb,
  options: CompactPendingOptions
): Promise<number> {
  const now = requireSafeInteger(options.now, 'now')
  const limit = boundedLimit(options.limit, DEFAULT_COMPACT_BATCH_SIZE, 'limit')
  const horizon = now + COMPACTION_HORIZON_SLACK_MS
  const deleted = await db.execute(sql`
    with ranked as (
      select
        seq,
        created_at,
        row_number() over (partition by dataset, entity_id order by seq desc) as rn
      from data_change
      where state = 'pending'
    )
    delete from data_change
    where seq in (
      select seq
      from ranked
      where rn > 1
        and created_at <= to_timestamp(${horizon}::numeric / 1000)
      order by seq
      limit ${limit}
    )
      and state = 'pending'
    returning seq
  `)
  return deleted.rows.length
}

/**
 * Deletes acknowledged changes whose acknowledgement is older than the cutoff.
 *
 * Age is measured from `updated_at`, which `ackChanges` stamps when the server confirms the change;
 * a row appended long ago but acked recently is therefore kept for the full window. `pending` and
 * `inflight` rows are never touched: deleting one could lose a change that never reached the server.
 *
 * Returns the number of deleted rows (bounded by `options.limit`).
 */
export async function pruneAckedChanges(
  db: ChangeLogDb,
  options: PruneAckedOptions
): Promise<number> {
  const cutoff = requireSafeInteger(options.cutoff, 'cutoff')
  const limit = boundedLimit(options.limit, DEFAULT_PRUNE_BATCH_SIZE, 'limit')
  const deleted = await db.execute(sql`
    delete from data_change
    where seq in (
      select seq
      from data_change
      where state = 'acked'
        and updated_at <= to_timestamp(${cutoff}::numeric / 1000)
      order by seq
      limit ${limit}
    )
      and state = 'acked'
    returning seq
  `)
  return deleted.rows.length
}
