/**
 * Transactional write core for `notes.todo-dependencies`.
 *
 * A dependency is one `task_dependencies` row; adding/removing one is a write to that table **and** an
 * outbox change committed in the same transaction, so a crash can never persist one without the
 * other. Kept separate from the mapper (`mapper/notes/todo-dependencies.ts`) so it can be exercised
 * by the plain Node test runner against an in-memory PGlite database (this module imports no Electron
 * / app-global ORM). The tables are written through SQL for the same reason as the other write cores:
 * the notes schema modules use extensionless imports, which the plain Node runner cannot resolve.
 *
 * ## Identity
 *
 * `task_dependencies` has no natural key beyond `(task_id, depends_on_task_id)`, so an edge is a
 * **set member**: its portable entity id is the deterministic UUIDv5 of the two todos' portable ids
 * (`todoDependencySyncId`), not a random id. The mapping row is written before the recorder resolves
 * it, so `syncIdFor()` reuses that deterministic id; two devices that add the same edge record the
 * same entity id and dedupe through a set-union merge.
 *
 * ## Recording
 *
 * `options.record` defaults to `true`; the mapper passes the process-wide `recordingEnabled`, so a
 * pristine build writes only the domain row and creates no identity mappings/outbox rows. A write
 * that recorded an outbox row notifies the edition-neutral local-change hook **after** the
 * transaction commits.
 *
 * ## DAG validation
 *
 * The dependency graph must stay acyclic for the ordering/Gantt consumers, so a new edge is
 * validated inside the write transaction before it is inserted (NOTES-04): both tasks must exist,
 * a task cannot depend on itself, and the edge must not close a cycle (a path from the prerequisite
 * back to the task through the existing edges). The check uses the existing row set, so concurrent
 * writers serialize through the same transaction and a rejected edge writes nothing.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type {
  ChangeRecorder,
  RecorderTransaction
} from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { ensureEntityMapping } from '../../../data-platform/adapters/local/appliers/deferred.ts'
import { todoDependencySyncId } from '../../../data-platform/adapters/local/appliers/todo-dependencies.ts'
import { todoDependencyPayload } from '../../../data-platform/adapters/local/payloads.ts'

const DATASET = 'notes.todo-dependencies' as const

/** Edition gate shared by every notes write core: `record: false` is what a pristine build passes. */
export interface TodoDependencyWriteOptions {
  record?: boolean
}

/**
 * Resolves the two portable todo ids of an edge.
 *
 * `syncIdFor()` creates a random id for a todo that has never been synced, exactly like the todo
 * write core does, so an edge recorded before the platform was enabled still gets stable identities.
 */
async function edgeSyncIds(
  tx: RecorderTransaction,
  recorder: ChangeRecorder,
  taskId: number,
  dependsOnTaskId: number
): Promise<{ taskSyncId: string; dependsOnSyncId: string; entityId: string }> {
  const { syncId: taskSyncId } = await recorder.syncIdFor(tx, 'notes.todos', String(taskId))
  const { syncId: dependsOnSyncId } = await recorder.syncIdFor(
    tx,
    'notes.todos',
    String(dependsOnTaskId)
  )
  return {
    taskSyncId,
    dependsOnSyncId,
    entityId: todoDependencySyncId(taskSyncId, dependsOnSyncId)
  }
}

/**
 * Validates an edge before it is written: both tasks must exist, no self-edge, and the edge must not
 * close a cycle. Runs inside the caller's transaction so validation and insertion see the same rows.
 */
async function assertEdgeIsValid(
  tx: RecorderTransaction,
  taskId: number,
  dependsOnTaskId: number
): Promise<void> {
  if (taskId === dependsOnTaskId) {
    throw new Error(`Task ${taskId} cannot depend on itself`)
  }

  const tasks = await tx.execute(sql`
    select id from todo_items where id in (${taskId}, ${dependsOnTaskId})
  `)
  const existing = new Set((tasks.rows as Array<{ id: number }>).map((row) => row.id))
  const missing = [taskId, dependsOnTaskId].filter((id) => !existing.has(id))
  if (missing.length > 0) {
    throw new Error(`Cannot add dependency: task ${missing.join(' and ')} does not exist`)
  }

  // A cycle exists when the prerequisite can already reach the dependent task by following its own
  // prerequisites. `union` (not `union all`) also keeps the walk terminating on pre-existing
  // corrupt cycles in old data.
  const reachable = await tx.execute(sql`
    with recursive reachable(id) as (
      select ${dependsOnTaskId}::int
      union
      select d.depends_on_task_id
      from task_dependencies d
      inner join reachable r on d.task_id = r.id
    )
    select 1 from reachable where id = ${taskId}::int limit 1
  `)
  if (reachable.rows.length > 0) {
    throw new Error(
      `Cannot add dependency ${taskId} -> ${dependsOnTaskId}: it would create a dependency cycle`
    )
  }
}

/**
 * Adds an edge (idempotent: a repeated call resolves to the same set member) and records the
 * canonical `notes.todo-dependencies` upsert in the same transaction.
 *
 * A self-edge, a missing task or an edge that would close a dependency cycle is rejected before any
 * row is written (NOTES-04), so the graph stays a DAG.
 *
 * Returns the local `task_dependencies.id`.
 */
export async function addDependencyTx(
  db: Orm,
  recorder: ChangeRecorder,
  taskId: number,
  dependsOnTaskId: number,
  options: TodoDependencyWriteOptions = {}
): Promise<number> {
  if (!Number.isInteger(taskId) || taskId <= 0) {
    throw new Error(
      `Cannot add dependency: task id must be a positive integer (received ${taskId})`
    )
  }
  if (!Number.isInteger(dependsOnTaskId) || dependsOnTaskId <= 0) {
    throw new Error(
      `Cannot add dependency: prerequisite id must be a positive integer (received ${dependsOnTaskId})`
    )
  }
  let recorded = false
  const edgeId = await db.transaction(async (tx) => {
    await assertEdgeIsValid(tx, taskId, dependsOnTaskId)
    const inserted = await tx.execute(sql`
      insert into task_dependencies (task_id, depends_on_task_id)
      values (${taskId}, ${dependsOnTaskId})
      on conflict (task_id, depends_on_task_id)
        do update set created_at = task_dependencies.created_at
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('addDependency: insert did not return an id')
    if (options.record !== false) {
      const { taskSyncId, dependsOnSyncId, entityId } = await edgeSyncIds(
        tx,
        recorder,
        taskId,
        dependsOnTaskId
      )
      // The deterministic identity must exist before the recorder resolves the local key.
      await ensureEntityMapping(tx, DATASET, String(row.id), entityId)
      await recorder.recordUpsert(tx, {
        dataset: DATASET,
        localId: String(row.id),
        value: todoDependencyPayload(taskSyncId, dependsOnSyncId),
        baseCursor: 0
      })
      recorded = true
    }
    return row.id
  })
  if (recorded) notifyLocalChange()
  return edgeId
}

/**
 * Removes an edge and records the tombstone in the same transaction.
 *
 * Returns `false` when the edge did not exist: a missing membership records nothing. The identity
 * mapping is written before the tombstone so the recorder can resolve the deterministic entity id
 * from the local row key; the delete path does not need the domain row any more.
 */
export async function deleteDependencyTx(
  db: Orm,
  recorder: ChangeRecorder,
  taskId: number,
  dependsOnTaskId: number,
  options: TodoDependencyWriteOptions = {}
): Promise<boolean> {
  let recorded = false
  const removed = await db.transaction(async (tx) => {
    const deleted = await tx.execute(sql`
      delete from task_dependencies
      where task_id = ${taskId} and depends_on_task_id = ${dependsOnTaskId}
      returning id
    `)
    const row = (deleted.rows as Array<{ id: number }>)[0]
    if (!row) return false
    if (options.record !== false) {
      const { entityId } = await edgeSyncIds(tx, recorder, taskId, dependsOnTaskId)
      await ensureEntityMapping(tx, DATASET, String(row.id), entityId)
      await recorder.recordDelete(tx, {
        dataset: DATASET,
        localId: String(row.id),
        baseCursor: 0
      })
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return removed
}

/**
 * Deletes every edge of one todo (as dependent and as prerequisite) and records one tombstone per
 * removed edge. Returns the number of removed rows.
 *
 * In practice the todo-delete write core runs first and the foreign-key cascade has already removed
 * the rows, so this is usually a no-op cleanup; it still has to record properly when it does find
 * rows (a standalone dependency cleanup).
 */
export async function deleteAllDependenciesForTaskTx(
  db: Orm,
  recorder: ChangeRecorder,
  taskId: number,
  options: TodoDependencyWriteOptions = {}
): Promise<number> {
  let recorded = false
  const removed = await db.transaction(async (tx) => {
    const deleted = await tx.execute(sql`
      delete from task_dependencies
      where task_id = ${taskId} or depends_on_task_id = ${taskId}
      returning id, task_id, depends_on_task_id
    `)
    const rows = deleted.rows as unknown as Array<{
      id: number
      task_id: number
      depends_on_task_id: number
    }>
    if (rows.length === 0) return 0
    if (options.record !== false) {
      for (const row of rows) {
        const { entityId } = await edgeSyncIds(tx, recorder, row.task_id, row.depends_on_task_id)
        await ensureEntityMapping(tx, DATASET, String(row.id), entityId)
        await recorder.recordDelete(tx, {
          dataset: DATASET,
          localId: String(row.id),
          baseCursor: 0
        })
      }
      recorded = true
    }
    return rows.length
  })
  if (recorded) notifyLocalChange()
  return removed
}
