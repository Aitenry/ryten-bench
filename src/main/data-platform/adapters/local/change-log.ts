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
import type { OpenBatch } from '../../ports/sync-store'

/** Drizzle instance or transaction: both expose the same query builders the adapter uses. */
export type ChangeLogDb = Pick<
  PgliteDatabase<typeof schema>,
  'insert' | 'select' | 'update' | 'delete'
>

export interface StoredChange extends ChangeRecord {
  seq: number
  state: 'pending' | 'inflight' | 'acked'
  attempts: number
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
    attempts: row.attempts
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
