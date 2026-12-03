/**
 * Transactional write core for the schedule mappers (`scheduled_tasks` / `scheduled_task_runs`).
 *
 * Kept separate from `mapper/schedule.ts` so it can be exercised by the plain Node test runner
 * against an in-memory PGlite database (this module imports no Electron / app-global ORM). The tables
 * are written through SQL because the harness schema modules use extensionless imports, which the
 * plain Node runner cannot resolve; the column names and defaults mirror
 * `src/main/database/schema/harness/scheduled.ts`.
 *
 * Every domain write and its outbox row(s) commit in one transaction, so a crash can never persist
 * one without the other. `options.record` defaults to `true`; the mapper passes the process-wide
 * edition-gated `recordingEnabled`, so a pristine build writes only the domain rows and appends no
 * outbox rows/identity mappings. A write that recorded a change notifies the edition-neutral
 * local-change hook **after** the commit.
 *
 * Covered write paths: create, update (including enable/disable), delete, and the run history writes
 * (`markRun` appends a run, `replaceRun` rewrites one in place). Deleting a schedule also cleans the
 * identity mappings of the run rows the foreign key cascades and any deferred run payload, because
 * the runs dataset does not emit individual tombstones for a cascade.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type { ChangeRecorder } from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { cleanupScheduleRunTraces } from '../../../data-platform/adapters/local/appliers/schedule-runs.ts'
import {
  findScheduleSyncIdForLocalId,
  recordScheduleDeleteInTransaction,
  recordScheduleRunUpsertInTransaction,
  recordScheduleUpsertInTransaction
} from './schedule-record.ts'

/** Edition gate shared by every schedule write core: `record: false` is what a pristine build passes. */
export interface ScheduleWriteOptions {
  record?: boolean
}

/** Fully serialized input of a new scheduled task (the mapper owns rule/JSON serialization). */
export interface ScheduledTaskCreateValues {
  id: string
  workspaceId: number | null
  topicId: number | null
  targetMode: string | null
  targetWorkspaceId: number | null
  targetMemoryScope: string | null
  agentConfigJson: string | null
  model: string | null
  title: string
  prompt: string
  whenKind: string
  whenJson: string
  nextRunAt: string
}

/**
 * Already-serialized update columns. `undefined` means "leave the column alone"; the mapper resolves
 * the domain patch (including the rule serialization) before calling the core.
 */
export interface ScheduledTaskPatchColumns {
  title?: string
  prompt?: string
  topicId?: number | null
  targetMode?: string | null
  targetWorkspaceId?: number | null
  targetMemoryScope?: string | null
  agentConfigJson?: string | null
  model?: string | null
  workspaceId?: number | null
  enabled?: boolean
  nextRunAt?: string | null
  lastRunAt?: string | null
  lastStatus?: string | null
  whenKind?: string
  whenJson?: string
}

/** One run's serialized write values (`usageJson` / `stepsJson` / `artifactsJson` are JSON text). */
export interface ScheduledTaskRunValues {
  status: string
  ranAt: string
  detail: string | null
  topicId: number | null
  dialogueId: number | null
  usageJson: string | null
  stepsJson: string | null
  artifactsJson: string | null
}

/** Values of a run append: it also updates the schedule's run bookkeeping. */
export interface ScheduledTaskRunMarkValues extends ScheduledTaskRunValues {
  nextRunAt: string | null
  enabled: boolean
}

/** Values of a run rewrite: the row's `ran_at`/entity id are immutable, so they are not part of it. */
export type ScheduledTaskRunReplaceValues = Omit<ScheduledTaskRunValues, 'ranAt'>

/** Inserts a schedule and records its canonical upsert in the same transaction. */
export async function createScheduledTaskTx(
  db: Orm,
  recorder: ChangeRecorder,
  values: ScheduledTaskCreateValues,
  options: ScheduleWriteOptions = {}
): Promise<void> {
  let recorded = false
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into scheduled_tasks
        (id, workspace_id, topic_id, target_mode, target_workspace_id, target_memory_scope,
         agent_config, model, title, prompt, when_kind, when_json, enabled, next_run_at,
         created_at, updated_at)
      values
        (${values.id}, ${values.workspaceId}, ${values.topicId}, ${values.targetMode},
         ${values.targetWorkspaceId}, ${values.targetMemoryScope}, ${values.agentConfigJson},
         ${values.model}, ${values.title}, ${values.prompt}, ${values.whenKind},
         ${values.whenJson}, true, ${values.nextRunAt}, now(), now())
    `)
    if (options.record !== false) {
      await recordScheduleUpsertInTransaction(tx, recorder, values.id)
      recorded = true
    }
  })
  // Notify only after the commit: a rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
}

/**
 * Updates a schedule and records the resulting row in the same transaction.
 *
 * Returns `false` when no row matched. `updated_at` is always refreshed, exactly like the mapper did
 * before recording was wired (an edit is an activity).
 */
export async function updateScheduledTaskTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: string,
  patch: ScheduledTaskPatchColumns,
  options: ScheduleWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const sets: SQL[] = [sql`updated_at = now()`]
    if (patch.title !== undefined) sets.push(sql`title = ${patch.title}`)
    if (patch.prompt !== undefined) sets.push(sql`prompt = ${patch.prompt}`)
    if (patch.topicId !== undefined) sets.push(sql`topic_id = ${patch.topicId}`)
    if (patch.targetMode !== undefined) sets.push(sql`target_mode = ${patch.targetMode}`)
    if (patch.targetWorkspaceId !== undefined) {
      sets.push(sql`target_workspace_id = ${patch.targetWorkspaceId}`)
    }
    if (patch.targetMemoryScope !== undefined) {
      sets.push(sql`target_memory_scope = ${patch.targetMemoryScope}`)
    }
    if (patch.agentConfigJson !== undefined) {
      sets.push(sql`agent_config = ${patch.agentConfigJson}`)
    }
    if (patch.model !== undefined) sets.push(sql`model = ${patch.model}`)
    if (patch.workspaceId !== undefined) sets.push(sql`workspace_id = ${patch.workspaceId}`)
    if (patch.enabled !== undefined) sets.push(sql`enabled = ${patch.enabled}`)
    if (patch.nextRunAt !== undefined) sets.push(sql`next_run_at = ${patch.nextRunAt}`)
    if (patch.lastRunAt !== undefined) sets.push(sql`last_run_at = ${patch.lastRunAt}`)
    if (patch.lastStatus !== undefined) sets.push(sql`last_status = ${patch.lastStatus}`)
    if (patch.whenKind !== undefined) sets.push(sql`when_kind = ${patch.whenKind}`)
    if (patch.whenJson !== undefined) sets.push(sql`when_json = ${patch.whenJson}`)

    const result = await tx.execute(sql`
      update scheduled_tasks set ${sql.join(sets, sql`, `)} where id = ${id} returning id
    `)
    if (result.rows.length === 0) return false
    if (options.record !== false) {
      await recordScheduleUpsertInTransaction(tx, recorder, id)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/**
 * Deletes a schedule (its run rows cascade) and records the tombstone in the same transaction.
 *
 * Returns `false` when no row matched (nothing is recorded then). The identity/deferred traces of the
 * cascaded runs are cleaned before the delete; the runs dataset itself emits no tombstones for a
 * cascade because the schedule tombstone propagates and cascades the same history on every device.
 */
export async function deleteScheduledTaskTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: string,
  options: ScheduleWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const deleted = await db.transaction(async (tx) => {
    const existing = await tx.execute(sql`
      select id from scheduled_tasks where id = ${id} limit 1
    `)
    if (existing.rows.length === 0) return false
    const scheduleSyncId = await findScheduleSyncIdForLocalId(tx, id)
    // The run rows cascade from the schedule delete; clean their mappings and deferred payloads
    // first, while the run rows (and their local ids) still exist.
    await cleanupScheduleRunTraces(tx, id, scheduleSyncId)
    await tx.execute(sql`delete from scheduled_tasks where id = ${id}`)
    if (options.record !== false) {
      await recordScheduleDeleteInTransaction(tx, recorder, id)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return deleted
}

/**
 * Appends one run: updates the schedule's run bookkeeping, inserts the history row and records both
 * entities in the same transaction. Returns the new `scheduled_task_runs.id`.
 *
 * The schedule update is recorded too because `last_run_at` / `last_status` / `next_run_at` are part
 * of the synced schedule value; the run row is a deterministic append-only entity.
 */
export async function markScheduledTaskRunTx(
  db: Orm,
  recorder: ChangeRecorder,
  taskId: string,
  run: ScheduledTaskRunMarkValues,
  options: ScheduleWriteOptions = {}
): Promise<number> {
  let recorded = false
  const runId = await db.transaction(async (tx) => {
    await tx.execute(sql`
      update scheduled_tasks set
        last_run_at = ${run.ranAt},
        last_status = ${run.status},
        next_run_at = ${run.nextRunAt},
        enabled = ${run.enabled},
        updated_at = ${run.ranAt}
      where id = ${taskId}
    `)
    if (options.record !== false) {
      await recordScheduleUpsertInTransaction(tx, recorder, taskId)
    }
    const inserted = await tx.execute(sql`
      insert into scheduled_task_runs
        (task_id, status, ran_at, detail, topic_id, dialogue_id, usage_json, steps_json,
         artifacts_json)
      values
        (${taskId}, ${run.status}, ${run.ranAt}, ${run.detail}, ${run.topicId},
         ${run.dialogueId}, ${run.usageJson}, ${run.stepsJson}, ${run.artifactsJson})
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('markScheduledTaskRun: run insert did not return an id')
    if (options.record !== false) {
      await recordScheduleRunUpsertInTransaction(tx, recorder, row.id)
      recorded = true
    }
    return row.id
  })
  if (recorded) notifyLocalChange()
  return runId
}

/**
 * Rewrites one existing run row in place (manual "re-run") and records the updated entity.
 *
 * The row id and `ran_at` are kept, so the deterministic run entity id stays the same and the change
 * is an upsert of that append-only entity. Returns `false` when the row does not exist.
 */
export async function replaceScheduledTaskRunTx(
  db: Orm,
  recorder: ChangeRecorder,
  taskId: string,
  runId: number,
  run: ScheduledTaskRunReplaceValues,
  options: ScheduleWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      update scheduled_task_runs set
        status = ${run.status},
        detail = ${run.detail},
        topic_id = ${run.topicId},
        dialogue_id = ${run.dialogueId},
        usage_json = ${run.usageJson},
        steps_json = ${run.stepsJson},
        artifacts_json = ${run.artifactsJson}
      where id = ${runId} and task_id = ${taskId}
      returning id
    `)
    if (result.rows.length === 0) return false
    if (options.record !== false) {
      await recordScheduleRunUpsertInTransaction(tx, recorder, runId)
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}
