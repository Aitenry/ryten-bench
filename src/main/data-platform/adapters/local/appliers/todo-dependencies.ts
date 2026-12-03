/**
 * `notes.todo-dependencies` applier: the directed "task depends on task" edges of the task planner.
 *
 * ## Identity
 *
 * A dependency is a **set member**, not an owned row: `task_dependencies` has no natural identity
 * beyond the `(task_id, depends_on_task_id)` unique pair, and adding the same edge twice is one
 * membership. The portable entity id is therefore the **deterministic UUIDv5 of the two todo
 * portable ids**:
 *
 * ```
 * entity_id = uuidv5(namespace, "<task sync_id>:<depends-on sync_id>")
 * data_entity_map(dataset = 'notes.todo-dependencies', local_id = String(task_dependencies.id),
 *                 sync_id  = entity_id)
 * ```
 *
 * Two devices that independently add the same edge agree on one member, so a set-union merge cannot
 * turn it into a duplicate. The direction is meaningful: `taskId` depends on `dependsOnTaskId`. The
 * ids used by the derivation are the `data_entity_map` identities of `notes.todos`, never local
 * serial keys, so the tombstone is self-describing and the pair is recomputable from the entity id.
 *
 * ## Payload
 *
 * ```
 * { "taskId": <notes.todos sync_id>, "dependsOnTaskId": <notes.todos sync_id> }
 * ```
 *
 * The table has no order/priority column: membership is the whole value.
 *
 * ## Missing referenced todos (deferral)
 *
 * The dataset is pulled independently, so an edge can arrive before one of its todos exists on this
 * device. `task_dependencies` has foreign keys into `todo_items`, so an eager insert would abort the
 * whole pull transaction. The applier resolves both portable ids through `data_entity_map` joined
 * against the live rows; when either is missing it stores the canonical payload in
 * `data_deferred_entity` with the shared `pending:` mapping marker (`appliers/deferred.ts`) and
 * writes nothing to `task_dependencies`. `TodoApplier` calls
 * {@link replayDeferredTodoDependencies} after creating a todo, so a deferred edge materialises in
 * the same transaction that made its todo visible.
 *
 * ## Tombstones and snapshots
 *
 * A tombstone removes the row and its mapping. Deleting a todo cascades its dependency rows on every
 * device (the todo tombstone propagates), so the dependency dataset does not need to emit tombstones
 * for edges that disappear because one of their todos was deleted; locally the todo write core/applier
 * cleans their mappings so no stale identity survives. A snapshot replaces exactly the mapped edges,
 * keeps an edge with an unsent local change, and retries deferred edges at the end.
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
import { uuidV5 } from './uuid.ts'

const DATASET = 'notes.todo-dependencies' as const

/**
 * Namespace of the deterministic `notes.todo-dependencies` entity ids. Changing it re-keys every
 * edge, so it is a wire-contract constant and must never be edited.
 */
const TODO_DEPENDENCY_SYNC_ID_NAMESPACE = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f'

/** Canonical `notes.todo-dependencies` payload. */
export interface TodoDependencyPayload {
  /** Portable `notes.todos` identity of the dependent task. */
  taskId: string
  /** Portable `notes.todos` identity of the prerequisite task. */
  dependsOnTaskId: string
}

/**
 * Deterministic UUIDv5 of the `(taskId, dependsOnTaskId)` pair.
 *
 * The separator makes the key injective over the pair (UUIDs never contain `:`). The order is
 * meaningful: the edge is directed.
 */
export function todoDependencySyncId(taskSyncId: string, dependsOnSyncId: string): string {
  return uuidV5(TODO_DEPENDENCY_SYNC_ID_NAMESPACE, `${taskSyncId}:${dependsOnSyncId}`)
}

/** Validates the canonical payload; malformed remote data is rejected, never half-written. */
export function parseTodoDependencyPayload(payload: string): TodoDependencyPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('notes.todo-dependencies payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('notes.todo-dependencies payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const taskId = record.taskId
  if (typeof taskId !== 'string' || !isUuid(taskId)) {
    throw new Error('notes.todo-dependencies payload: taskId must be a UUID')
  }
  const dependsOnTaskId = record.dependsOnTaskId
  if (typeof dependsOnTaskId !== 'string' || !isUuid(dependsOnTaskId)) {
    throw new Error('notes.todo-dependencies payload: dependsOnTaskId must be a UUID')
  }
  return { taskId, dependsOnTaskId }
}

/**
 * Resolves a portable todo id to the local `todo_items.id` that currently exists. Joining the domain
 * table rejects a stale mapping whose row was deleted (the FK insert would fail otherwise).
 */
async function resolveTodoLocalId(
  tx: PgliteTransaction,
  todoSyncId: string
): Promise<number | null> {
  const rows = await tx.execute(sql`
    select m.local_id
    from data_entity_map m
    join todo_items t on t.id::text = m.local_id
    where m.dataset = 'notes.todos' and m.sync_id = ${todoSyncId}
    limit 1
  `)
  const row = (rows.rows as Array<{ local_id: string }>)[0]
  if (!row) return null
  const todoId = Number(row.local_id)
  return Number.isSafeInteger(todoId) ? todoId : null
}

/**
 * Inserts (or keeps) the edge when both todos resolve.
 *
 * Returns `false` without writing anything when either todo is missing, so the caller can defer
 * instead of aborting the pull with a foreign-key failure. The unique `(task_id, depends_on_task_id)`
 * constraint is the idempotency key: a replay resolves to the same row through the ON CONFLICT
 * branch, which returns the existing id without changing the membership.
 */
async function materializeTodoDependency(
  tx: PgliteTransaction,
  entityId: string,
  payload: TodoDependencyPayload
): Promise<boolean> {
  const taskId = await resolveTodoLocalId(tx, payload.taskId)
  if (taskId === null) return false
  const dependsOnTaskId = await resolveTodoLocalId(tx, payload.dependsOnTaskId)
  if (dependsOnTaskId === null) return false
  const inserted = await tx.execute(sql`
    insert into task_dependencies (task_id, depends_on_task_id)
    values (${taskId}, ${dependsOnTaskId})
    on conflict (task_id, depends_on_task_id)
      do update set created_at = task_dependencies.created_at
    returning id
  `)
  const row = (inserted.rows as Array<{ id: number }>)[0]
  if (!row) throw new Error('notes.todo-dependencies insert did not return an id')
  await ensureEntityMapping(tx, DATASET, String(row.id), entityId)
  await clearDeferredPayload(tx, DATASET, entityId)
  return true
}

/** Removes the edge row (when it was materialised) and its identity mapping. */
async function deleteTodoDependency(tx: PgliteTransaction, syncId: string): Promise<void> {
  const mapping = await findEntityMapping(tx, DATASET, syncId)
  if (mapping !== null && !isDeferredLocalId(mapping) && /^\d+$/.test(mapping)) {
    await tx.execute(sql`delete from task_dependencies where id = ${Number(mapping)}`)
  }
  await deleteEntityMapping(tx, DATASET, syncId)
  await clearDeferredPayload(tx, DATASET, syncId)
}

/**
 * Retries every deferred edge whose todos have since been created locally.
 *
 * Called by {@link TodoApplier} inside its own transaction, so an edge becomes visible in the same
 * commit that made its todos exist. `todoSyncId` optionally narrows the replay to one todo. Malformed
 * or mismatched deferred payloads are dropped: they can never materialise and would otherwise be
 * retried forever.
 */
export async function replayDeferredTodoDependencies(
  tx: PgliteTransaction,
  todoSyncId?: string
): Promise<void> {
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: TodoDependencyPayload
    try {
      payload = parseTodoDependencyPayload(entity.payload)
    } catch {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (todoDependencySyncId(payload.taskId, payload.dependsOnTaskId) !== entity.syncId) {
      await deleteEntityMapping(tx, DATASET, entity.syncId)
      await clearDeferredPayload(tx, DATASET, entity.syncId)
      continue
    }
    if (
      todoSyncId !== undefined &&
      payload.taskId !== todoSyncId &&
      payload.dependsOnTaskId !== todoSyncId
    ) {
      continue
    }
    await materializeTodoDependency(tx, entity.syncId, payload)
  }
}

/**
 * Cleans the identity/deferred traces of the edges that a deleted todo cascades away.
 *
 * Called by the todo write core (local delete) and {@link TodoApplier} (remote tombstone/snapshot
 * removal) **before** the todo row is deleted. No edge tombstones are recorded: the todo tombstone
 * propagates to every device and cascades the same edges there.
 */
export async function cleanupTodoDependenciesForDeletedTodo(
  tx: PgliteTransaction,
  todoLocalId: number
): Promise<void> {
  const todoMapping = await tx.execute(sql`
    select sync_id from data_entity_map
    where dataset = 'notes.todos' and local_id = ${String(todoLocalId)}
    limit 1
  `)
  const todoSyncId = (todoMapping.rows as Array<{ sync_id: string }>)[0]?.sync_id ?? null

  const edges = await tx.execute(sql`
    select id from task_dependencies
    where task_id = ${todoLocalId} or depends_on_task_id = ${todoLocalId}
  `)
  for (const row of edges.rows as Array<{ id: number }>) {
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${DATASET} and local_id = ${String(row.id)}
    `)
  }
  if (todoSyncId === null) return
  // A deferred edge that references the deleted todo can never materialise.
  for (const entity of await listDeferredEntities(tx, DATASET)) {
    let payload: TodoDependencyPayload
    try {
      payload = parseTodoDependencyPayload(entity.payload)
    } catch {
      continue
    }
    if (payload.taskId !== todoSyncId && payload.dependsOnTaskId !== todoSyncId) continue
    await deleteEntityMapping(tx, DATASET, entity.syncId)
    await clearDeferredPayload(tx, DATASET, entity.syncId)
  }
}

export class TodoDependenciesApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`TodoDependenciesApplier received ${change.dataset}`)
    if (change.op === 'delete') {
      await deleteTodoDependency(tx, change.entityId)
      return
    }
    const payload = parseTodoDependencyPayload(change.payload)
    // The entity id is derived from the payload: a payload that does not hash to its id is either
    // corrupt or a different member, and applying it would corrupt the set identity.
    if (todoDependencySyncId(payload.taskId, payload.dependsOnTaskId) !== change.entityId) {
      throw new Error('notes.todo-dependencies payload does not match the entity id')
    }
    if (await materializeTodoDependency(tx, change.entityId, payload)) return
    // Missing referenced todo: remember the edge without writing a row the FK would reject.
    await deferEntity(tx, DATASET, change.entityId, change.payload)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`TodoDependenciesApplier received ${dataset}`)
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
      await deleteTodoDependency(tx, row.sync_id)
    }
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
    // The snapshot may list an edge before the todos it references; retry after both apps have run.
    await replayDeferredTodoDependencies(tx)
  }
}
