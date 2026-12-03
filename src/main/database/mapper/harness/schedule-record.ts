/**
 * Shared recorder helpers for the `assistant.schedules` / `assistant.schedule-runs` write cores.
 *
 * Kept in its own Electron-free module so the schedule write core and the backup exporter can both
 * build the canonical payload from the *persisted* row: the recorder must append exactly the bytes
 * the exporter would later read, otherwise a backup would not be a faithful snapshot of what sync
 * sent. The `timestamptz` columns are read back as the database's canonical text (not re-serialised
 * from a `Date`), which is what makes a re-export byte-identical after a restore.
 *
 * The recorded values are the canonical payloads parsed by the appliers
 * (`data-platform/adapters/local/appliers/{schedules,schedule-runs}.ts`): the workspace identity is
 * the path-derived `workspaceKey` (never the local serial), the target session is the portable
 * `assistant.topics` id, and a run entity id is the deterministic UUIDv5 of the schedule id and the
 * run's start timestamp. The run mapping is written before the recorder resolves the local key, so
 * `syncIdFor()` reuses the deterministic id instead of generating a random one (the same pattern as
 * `notes.document-links` / `assistant.messages`).
 */
import { sql } from 'drizzle-orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { ensureEntityMapping } from '../../../data-platform/adapters/local/appliers/deferred.ts'
import { scheduleRunSyncId } from '../../../data-platform/adapters/local/appliers/schedule-runs.ts'
import { workspaceKeyForPath } from '../../../data-platform/adapters/local/appliers/workspace-identity.ts'
import {
  schedulePayloadFromRow,
  scheduleRunPayloadFromRow,
  type ScheduleRowPayloadSource
} from '../../../data-platform/adapters/local/payloads.ts'

const SCHEDULES_DATASET = 'assistant.schedules' as const
const SCHEDULE_RUNS_DATASET = 'assistant.schedule-runs' as const

/** `scheduled_tasks` row plus the local reference columns the portable payload is derived from. */
interface ScheduleRecordRow extends ScheduleRowPayloadSource {
  id: string
  workspace_id: number | null
  topic_id: number | null
  target_workspace_id: number | null
}

/** `scheduled_task_runs` row plus the owning schedule's local text id. */
export interface ScheduleRunRecordRow {
  id: number
  task_id: string
  status: string
  ran_at: string
  detail: string | null
}

/** Reads one persisted schedule row in the shape the canonical payload builder expects. */
async function readScheduleRecordRow(
  tx: RecorderTransaction,
  taskId: string
): Promise<ScheduleRecordRow | null> {
  const result = await tx.execute(sql`
    select id, workspace_id, topic_id, target_workspace_id, title, prompt, enabled, when_kind,
           when_json, next_run_at, last_run_at, last_status, created_at, updated_at,
           target_mode, target_memory_scope, agent_config, model
    from scheduled_tasks where id = ${taskId} limit 1
  `)
  return (result.rows as unknown as ScheduleRecordRow[])[0] ?? null
}

/** Reads a workspace's path inside the transaction that is about to derive its portable key. */
async function readWorkspaceKey(
  tx: RecorderTransaction,
  workspaceId: number | null
): Promise<string | null> {
  if (workspaceId === null) return null
  const rows = await tx.execute(sql`select path from workspace where id = ${workspaceId} limit 1`)
  const path = (rows.rows as Array<{ path: string }>)[0]?.path
  return path === undefined ? null : workspaceKeyForPath(path)
}

/**
 * Appends the canonical `assistant.schedules` upsert of a persisted row.
 *
 * The target session and both workspaces are resolved to their portable identities here; a
 * reference that cannot be mapped (a deleted workspace/topic) is recorded as `null` rather than
 * aborting the write: the local row already exists, and the sync identity of the row itself is what
 * the outbox needs.
 */
export async function recordScheduleUpsertInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  taskId: string
): Promise<void> {
  const row = await readScheduleRecordRow(tx, taskId)
  if (!row) {
    throw new Error(`assistant.schedules: schedule ${taskId} disappeared inside its transaction`)
  }
  const topicId =
    row.topic_id === null
      ? null
      : (
          await recorder.syncIdFor(tx, 'assistant.topics', String(row.topic_id))
        ).syncId
  const workspaceKey = await readWorkspaceKey(tx, row.workspace_id)
  const targetWorkspaceKey = await readWorkspaceKey(tx, row.target_workspace_id)
  await recorder.recordUpsert(tx, {
    dataset: SCHEDULES_DATASET,
    localId: taskId,
    value: schedulePayloadFromRow(row, { workspaceKey, targetWorkspaceKey, topicId }),
    baseCursor: 0
  })
}

/** Reads the `assistant.schedules` portable id already mapped to a local task, or `null`. */
export async function findScheduleSyncIdForLocalId(
  tx: RecorderTransaction,
  taskId: string
): Promise<string | null> {
  const rows = await tx.execute(sql`
    select sync_id from data_entity_map
    where dataset = ${SCHEDULES_DATASET} and local_id = ${taskId}
    limit 1
  `)
  return (rows.rows as Array<{ sync_id: string }>)[0]?.sync_id ?? null
}

/** Appends the tombstone of a schedule that is being deleted locally. */
export async function recordScheduleDeleteInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  taskId: string
): Promise<void> {
  await recorder.recordDelete(tx, {
    dataset: SCHEDULES_DATASET,
    localId: taskId,
    baseCursor: 0
  })
}

/** Reads one persisted run row in the shape the canonical payload builder expects. */
export async function readScheduleRunRecordRow(
  tx: RecorderTransaction,
  runId: number
): Promise<ScheduleRunRecordRow | null> {
  const result = await tx.execute(sql`
    select id, task_id, status, ran_at, detail
    from scheduled_task_runs where id = ${runId} limit 1
  `)
  return (result.rows as unknown as ScheduleRunRecordRow[])[0] ?? null
}

/**
 * Appends the canonical `assistant.schedule-runs` upsert of a persisted run row.
 *
 * Returns `false` when the row no longer exists. The deterministic mapping must exist before the
 * recorder resolves the local key, otherwise the change would be stamped with a random entity id.
 */
export async function recordScheduleRunUpsertInTransaction(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  runId: number
): Promise<boolean> {
  const row = await readScheduleRunRecordRow(tx, runId)
  if (!row) return false
  const { syncId: scheduleSyncId } = await recorder.syncIdFor(
    tx,
    SCHEDULES_DATASET,
    row.task_id
  )
  const value = scheduleRunPayloadFromRow(row, scheduleSyncId)
  const entityId = scheduleRunSyncId(scheduleSyncId, value.startedAt)
  await ensureEntityMapping(tx, SCHEDULE_RUNS_DATASET, String(row.id), entityId)
  await recorder.recordUpsert(tx, {
    dataset: SCHEDULE_RUNS_DATASET,
    localId: String(row.id),
    value,
    baseCursor: 0
  })
  return true
}
