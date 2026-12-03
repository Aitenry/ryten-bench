/**
 * `assistant.schedule-runs` applier: the permanent execution history of `assistant.schedules`.
 *
 * ## Identity
 *
 * A run row is append-only and has no portable key beyond its position in the schedule's history.
 * The portable entity id is therefore the **deterministic UUIDv5 of the owning schedule's portable
 * id and the run's start timestamp**:
 *
 * ```
 * entity_id = uuidv5(namespace, "<schedule sync_id>:<startedAt>")
 * ```
 *
 * The timestamp is normalised to ISO-8601 UTC, which is exactly what the local recorder and the
 * backup exporter derive from the persisted row (see `canonicalRunStartedAt`). Two devices in
 * different database time zones therefore still agree on one entity, and a replay after a crash is a
 * no-op. `(schedule, startedAt)` is treated as the natural key: a manual re-run overwrites the same
 * local history row (keeping its `ran_at`), so it keeps the same entity id and the outbox carries an
 * upsert of that entity. Because the dataset is append-only, a peer that already materialised the run
 * keeps its first summary; the schedule's `lastStatus` still propagates through the schedule dataset.
 *
 * ## Payload
 *
 * ```
 * { "scheduleId": <assistant.schedules sync_id>, "startedAt": <run start as ISO-8601 UTC>,
 *   "status": "completed" | "cancelled" | "failed", "detail": <text|null> }
 * ```
 *
 * `ran_at` is the run's start time (the schema has no separate finished time); `detail` is the
 * human-readable failure reason / extra information. `startedAt` is normalised to ISO-8601 UTC
 * instead of the database's session-local `timestamptz` text: the entity id is derived from it, so
 * two devices in different database time zones must derive the same id for the same instant. The
 * execution diagnostics that reference local rows (`topic_id`, `dialogue_id`, `usage_json`,
 * `steps_json`, `artifacts_json`) are intentionally not part of the wire payload: they are
 * device-local instrumentation of one execution (the run reads them back from local data), and
 * excluding them keeps the append-only rows small and stable. A run entity therefore exports the
 * per-run summary only.
 *
 * ## Append-only apply
 *
 * `apply` is **insert-if-absent**: when the mapping already points at a live local row the change is
 * ignored, so a replayed or re-ordered stream never duplicates a run. Ordering in the UI is the
 * persisted `ran_at`, not the arrival order.
 *
 * ## Missing schedule (deferral)
 *
 * The runs dataset may be applied before the schedule it belongs to exists locally (independent
 * dataset pulls, a restore order, a crash between dataset transactions). Because
 * `scheduled_task_runs.task_id` is a foreign key, the applier defers instead of failing: the canonical
 * payload is stored in `data_deferred_entity` with the shared `pending:` mapping marker. The schedule
 * applier calls {@link replayDeferredScheduleRuns} after it materialises a schedule, so every deferred
 * run materialises in the same transaction that made its schedule exist.
 *
 * ## Tombstones
 *
 * The sync pipeline itself does not need per-run tombstones: deleting a schedule cascades its runs on
 * every device (the schedule tombstone propagates and the foreign key removes the history there too,
 * while the schedule applier cleans the local run mappings). An explicit run tombstone is still
 * honoured — it removes the row and its mapping — so a future "forget one run" feature needs no wire
 * change.
 */
import { sql } from 'drizzle-orm'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import { isUuid } from '../../../domain/change.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import {
  clearDeferredPayload,
  deferEntity,
  deleteEntityMapping,
  ensureEntityMapping,
  findEntityMapping,
  isDeferredLocalId,
  listDeferredEntities
} from './deferred.ts'
import type { ScheduleRunStatus } from './schedules.ts'
import { uuidV5 } from './uuid.ts'

const DATASET = 'assistant.schedule-runs' as const

/**
 * Namespace of the deterministic `assistant.schedule-runs` entity ids. Changing it re-keys every
 * run, so it is a wire-contract constant and must never be edited.
 */
const SCHEDULE_RUN_SYNC_ID_NAMESPACE = '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a'

/** Canonical `assistant.schedule-runs` payload. */
export interface ScheduleRunPayload {
  /** Portable `assistant.schedules` id of the owning schedule. */
  scheduleId: string
  /** Canonical `scheduled_task_runs.ran_at` text (the run's start time). */
  startedAt: string
  status: ScheduleRunStatus
  /** Failure reason / extra information, or `null`. */
  detail: string | null
}

/**
 * The persisted columns the canonical run payload is built from. `ran_at` is TEXT on purpose: the
 * database's canonical timestamp text is the wire value.
 */
export interface ScheduleRunRowPayloadSource {
  status: string
  ran_at: string
  detail: string | null
}

/** Deterministic entity id of one run: the UUIDv5 of the schedule id and the start timestamp. */
export function scheduleRunSyncId(scheduleSyncId: string, startedAt: string): string {
  return uuidV5(SCHEDULE_RUN_SYNC_ID_NAMESPACE, `${scheduleSyncId}:${startedAt}`)
}

function parseRunStatus(value: unknown): ScheduleRunStatus {
  if (value !== 'completed' && value !== 'cancelled' && value !== 'failed') {
    throw new Error(
      `assistant.schedule-runs payload: status must be completed/cancelled/failed (got ${String(value)})`
    )
  }
  return value
}

/**
 * Canonical wire form of a run's start time: ISO-8601 UTC.
 *
 * The persisted column is `timestamptz`, whose text representation depends on the database session
 * time zone; deriving the entity id from that text would let two devices in different time zones
 * disagree about the same run. The UTC ISO form is derived from the instant and is therefore stable
 * across devices and across a save/reload of the row.
 */
export function canonicalRunStartedAt(ranAt: string): string {
  const date = new Date(ranAt)
  const time = date.getTime()
  if (Number.isNaN(time)) {
    throw new Error(`assistant.schedule-runs: ran_at is not a valid timestamp (${ranAt})`)
  }
  return date.toISOString()
}

/** Builds the canonical `assistant.schedule-runs` payload from the persisted row. */
export function scheduleRunPayloadFromRow(
  row: ScheduleRunRowPayloadSource,
  scheduleSyncId: string
): ScheduleRunPayload {
  return {
    scheduleId: scheduleSyncId,
    startedAt: canonicalRunStartedAt(row.ran_at),
    status: parseRunStatus(row.status),
    detail: row.detail
  }
}

/** Validates the canonical payload; malformed remote data is rejected, never half-written. */
export function parseScheduleRunPayload(payload: string): ScheduleRunPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('assistant.schedule-runs payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('assistant.schedule-runs payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const scheduleId = record.scheduleId
  if (typeof scheduleId !== 'string' || !isUuid(scheduleId)) {
    throw new Error('assistant.schedule-runs payload: scheduleId must be a UUID')
  }
  const startedAt = record.startedAt
  if (typeof startedAt !== 'string' || startedAt.trim() === '') {
    throw new Error('assistant.schedule-runs payload: startedAt is required and must be a string')
  }
  if (Number.isNaN(Date.parse(startedAt))) {
    throw new Error('assistant.schedule-runs payload: startedAt must be a valid timestamp')
  }
  const detail = record.detail
  if (detail !== undefined && detail !== null && typeof detail !== 'string') {
    throw new Error('assistant.schedule-runs payload: detail must be a string or null')
  }
  return {
    scheduleId,
    startedAt,
    status: parseRunStatus(record.status),
    detail: detail ?? null
  }
}

/**
 * Resolves a portable schedule id to the local `scheduled_tasks.id` that currently exists. Joining
 * the domain table rejects a stale mapping whose row was deleted.
 */
async function resolveScheduleLocalId(
  tx: PgliteTransaction,
  scheduleSyncId: string
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select m.local_id
    from data_entity_map m
    join scheduled_tasks t on t.id = m.local_id
    where m.dataset = 'assistant.schedules' and m.sync_id = ${scheduleSyncId}
    limit 1
  `)
  return (rows.rows as Array<{ local_id: string }>)[0]?.local_id ?? null
}

async function runRowExists(tx: PgliteTransaction, localId: number): Promise<boolean> {
  const rows = await tx.execute(
    sql`select 1 from scheduled_task_runs where id = ${localId} limit 1`
  )
  return rows.rows.length > 0
}

/** Inserts the run row and rewrites the mapping from the marker to the real row. */
async function insertRun(
  tx: PgliteTransaction,
  syncId: string,
  payload: ScheduleRunPayload,
  scheduleLocalId: string
): Promise<void> {
  const inserted = await tx.execute(sql`
    insert into scheduled_task_runs (task_id, status, ran_at, detail)
    values (${scheduleLocalId}, ${payload.status}, ${payload.startedAt}, ${payload.detail})
    returning id
  `)
  const row = (inserted.rows as Array<{ id: number }>)[0]
  if (!row) throw new Error('assistant.schedule-runs insert did not return an id')
  await ensureEntityMapping(tx, DATASET, String(row.id), syncId)
  await clearDeferredPayload(tx, DATASET, syncId)
}

/**
 * Materialises one run when its schedule exists.
 *
 * Returns `false` without writing anything while the schedule is still missing, so the caller keeps
 * the deferred payload for the next replay.
 */
async function materializeRun(
  tx: PgliteTransaction,
  syncId: string,
  payload: ScheduleRunPayload
): Promise<boolean> {
  const scheduleLocalId = await resolveScheduleLocalId(tx, payload.scheduleId)
  if (scheduleLocalId === null) return false
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
    if (await runRowExists(tx, Number(mapping))) {
      // Append-only: the run is already there; a replay or a racing apply must not duplicate it.
      await ensureEntityMapping(tx, DATASET, mapping, syncId)
      await clearDeferredPayload(tx, DATASET, syncId)
      return true
    }
    await deleteEntityMapping(tx, DATASET, syncId)
  }
  await insertRun(tx, syncId, payload, scheduleLocalId)
  return true
}

/** Deletes one run row and its mapping (an explicit run tombstone; the normal path cascades). */
async function deleteRun(tx: PgliteTransaction, syncId: string): Promise<void> {
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
    await tx.execute(sql`delete from scheduled_task_runs where id = ${Number(mapping)}`)
  }
  await deleteEntityMapping(tx, DATASET, syncId)
  await clearDeferredPayload(tx, DATASET, syncId)
}

/**
 * Retries every deferred run, optionally limited to one schedule.
 *
 * Called by the schedule applier inside its own transaction, so a run becomes visible in the same
 * commit that created its schedule. Malformed or mismatched payloads are dropped: they can never
 * materialise and would otherwise be retried forever.
 */
export async function replayDeferredScheduleRuns(
  tx: PgliteTransaction,
  scheduleSyncId?: string
): Promise<void> {
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: ScheduleRunPayload
    try {
      payload = parseScheduleRunPayload(entity.payload)
    } catch {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (scheduleRunSyncId(payload.scheduleId, payload.startedAt) !== entity.syncId) {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (scheduleSyncId !== undefined && payload.scheduleId !== scheduleSyncId) continue
    await materializeRun(tx, entity.syncId, payload)
  }
}

/**
 * Cleans the identity/deferred traces of the runs that a deleted schedule cascades away.
 *
 * Called by the schedule applier and the schedule write core **before** the schedule row is deleted
 * (its runs disappear through the foreign key). Run tombstones are deliberately not emitted: the
 * schedule tombstone propagates and cascades the same history on every device.
 *
 * `scheduleLocalId` identifies the local run rows when they still exist (the local delete path);
 * `scheduleSyncId` identifies still-deferred run payloads (the remote tombstone path).
 */
export async function cleanupScheduleRunTraces(
  tx: PgliteTransaction,
  scheduleLocalId: string | null,
  scheduleSyncId: string | null
): Promise<void> {
  if (scheduleLocalId !== null) {
    const runs = await tx.execute(sql`
      select id from scheduled_task_runs where task_id = ${scheduleLocalId}
    `)
    for (const row of runs.rows as Array<{ id: number }>) {
      await tx.execute(sql`
        delete from data_entity_map
        where dataset = ${DATASET} and local_id = ${String(row.id)}
      `)
    }
  }
  if (scheduleSyncId === null) return
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: ScheduleRunPayload
    try {
      payload = parseScheduleRunPayload(entity.payload)
    } catch {
      continue
    }
    if (payload.scheduleId !== scheduleSyncId) continue
    await deleteEntityMapping(tx, DATASET, entity.syncId)
    await clearDeferredPayload(tx, DATASET, entity.syncId)
  }
}

export class ScheduleRunsApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) {
      throw new Error(`ScheduleRunsApplier received ${change.dataset}`)
    }
    if (change.op === 'delete') {
      await deleteRun(tx, change.entityId)
      return
    }
    const payload = parseScheduleRunPayload(change.payload)
    // The entity id is derived from the payload: a payload that does not hash to its id would store
    // the run under the wrong content-addressed identity.
    if (scheduleRunSyncId(payload.scheduleId, payload.startedAt) !== change.entityId) {
      throw new Error('assistant.schedule-runs payload does not match the entity id')
    }
    if (await materializeRun(tx, change.entityId, payload)) return
    // Missing schedule: remember the run without writing a row the foreign key would reject.
    await deferEntity(tx, DATASET, change.entityId, change.payload)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`ScheduleRunsApplier received ${dataset}`)
    const present = new Set(entities.map((entity) => entity.entityId))
    // Never delete an entity that still has an unsent local change: the snapshot predates it.
    const pending = await tx.execute(sql`
      select entity_id from data_change
      where dataset = ${DATASET} and state in ('pending', 'inflight')
    `)
    for (const row of pending.rows as Array<{ entity_id: string }>) {
      present.add(row.entity_id)
    }
    const mapped = await tx.execute(sql`
      select sync_id from data_entity_map where dataset = ${DATASET}
    `)
    for (const row of mapped.rows as Array<{ sync_id: string }>) {
      if (present.has(row.sync_id)) continue
      await deleteRun(tx, row.sync_id)
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
    // The snapshot may list runs before their schedules; retry at the end.
    await replayDeferredScheduleRuns(tx)
  }
}
