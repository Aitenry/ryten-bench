/**
 * `notes.todos` applier.
 *
 * The domain table keeps its historical serial primary key; the portable identity lives in
 * `data_entity_map`. Upserts are idempotent: a replayed change updates the same row instead of
 * inserting a second one. A snapshot replaces exactly the rows this dataset owns, so unrelated
 * local todos (other datasets) are never touched.
 */
import { sql } from 'drizzle-orm'
import { data_entity_map } from '../../../../database/schema/data-platform.ts'
import { todo_items } from '../../../../database/schema/notes/todo.ts'
import type { DatasetId } from '../../../../../shared/data-platform/datasets.ts'
import type { RemoteChange } from '../../../ports/cloud.ts'
import type { DatasetApplier, PgliteTransaction } from '../sync-store.ts'
import {
  cleanupTodoDependenciesForDeletedTodo,
  replayDeferredTodoDependencies
} from './todo-dependencies.ts'
import { pruneSnapshotRows } from './snapshot.ts'
import { cleanupLibraryEntriesForItem, replayDeferredLibraryEntries } from './library-entries.ts'
import { ensureEntryAtRootTx } from '../../../../database/mapper/notes/library-placement-tx.ts'

export interface TodoPayload {
  title: string
  content: string | null
  summary: string | null
  tags: string[]
  imageId: string | null
  dueDate: string | null
  priority: number
  status: number
  createdAt: string | null
  updatedAt: string | null
  startedAt: string | null
  completedAt: string | null
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new Error(`notes.todos payload: ${field} must be a string`)
  return value
}

function intField(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`notes.todos payload: ${field} must be an integer`)
  }
  return value
}

function stringArrayField(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`notes.todos payload: ${field} must be a string array`)
  }
  return value as string[]
}

/** Validates the canonical payload; malformed remote data is rejected, never half-written. */
export function parseTodoPayload(payload: string): TodoPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('notes.todos payload is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null)
    throw new Error('notes.todos payload must be an object')
  const record = raw as Record<string, unknown>
  if (typeof record.title !== 'string') throw new Error('notes.todos payload: title is required')
  return {
    title: record.title,
    content: optionalString(record.content, 'content'),
    summary: optionalString(record.summary, 'summary'),
    tags: stringArrayField(record.tags, 'tags'),
    imageId: optionalString(record.imageId, 'imageId'),
    dueDate: optionalString(record.dueDate, 'dueDate'),
    priority: intField(record.priority ?? 0, 'priority'),
    status: intField(record.status ?? 0, 'status'),
    createdAt: optionalString(record.createdAt, 'createdAt'),
    updatedAt: optionalString(record.updatedAt, 'updatedAt'),
    startedAt: optionalString(record.startedAt, 'startedAt'),
    completedAt: optionalString(record.completedAt, 'completedAt')
  }
}

const DATASET = 'notes.todos' as const

async function resolveImageId(
  tx: PgliteTransaction,
  imageId: string | null
): Promise<string | null> {
  if (!imageId) return null
  const rows = await tx.execute(sql`select id from images where id = ${imageId} limit 1`)
  return rows.rows.length > 0 ? imageId : null
}

export class TodoApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) throw new Error(`TodoApplier received ${change.dataset}`)
    const localId = await this.findLocalId(tx, change.entityId)
    if (change.op === 'delete') {
      if (localId !== null) {
        await cleanupLibraryEntriesForItem(tx, 'todo', localId)
        // Edges of the todo cascade from the row; clean their identity/deferred traces first.
        await cleanupTodoDependenciesForDeletedTodo(tx, localId)
        await tx.delete(todo_items).where(sql`${todo_items.id} = ${localId}`)
        await tx
          .delete(data_entity_map)
          .where(
            sql`${data_entity_map.dataset} = ${DATASET} and ${data_entity_map.local_id} = ${localId}`
          )
      }
      return
    }
    const payload = parseTodoPayload(change.payload)
    const imageId = await resolveImageId(tx, payload.imageId)
    if (localId !== null) {
      await tx
        .update(todo_items)
        .set({
          title: payload.title,
          content: payload.content,
          summary: payload.summary,
          tags: JSON.stringify(payload.tags),
          image_id: imageId,
          due_date: payload.dueDate,
          priority: payload.priority,
          status: payload.status,
          created_at: payload.createdAt ?? undefined,
          updated_at: payload.updatedAt ?? undefined,
          started_at: payload.startedAt,
          completed_at: payload.completedAt
        })
        .where(sql`${todo_items.id} = ${localId}`)
      // An edge that was deferred while one of its todos was missing may now materialise.
      await replayDeferredTodoDependencies(tx, change.entityId)
      await ensureEntryAtRootTx(tx as never, 'todo', localId)
      await replayDeferredLibraryEntries(tx)
      return
    }
    const inserted = await tx.execute(sql`
      insert into todo_items
        (title, content, summary, tags, image_id, due_date, priority, status, created_at, updated_at, started_at, completed_at)
      values
        (${payload.title}, ${payload.content}, ${payload.summary}, ${JSON.stringify(payload.tags)}, ${imageId},
         ${payload.dueDate}, ${payload.priority}, ${payload.status}, ${payload.createdAt ?? new Date().toISOString()},
         ${payload.updatedAt ?? new Date().toISOString()}, ${payload.startedAt}, ${payload.completedAt})
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) throw new Error('notes.todos insert did not return an id')
    await tx
      .insert(data_entity_map)
      .values({ dataset: DATASET, local_id: String(row.id), sync_id: change.entityId })
      .onConflictDoNothing()
    // Edges deferred while this todo was missing materialise in the same transaction.
    await replayDeferredTodoDependencies(tx, change.entityId)
    await ensureEntryAtRootTx(tx as never, 'todo', row.id)
    await replayDeferredLibraryEntries(tx)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) throw new Error(`TodoApplier received ${dataset}`)
    await pruneSnapshotRows(tx, DATASET, entities, async (innerTx, row) => {
      const localId = Number(row.localId)
      if (Number.isSafeInteger(localId)) {
        await cleanupLibraryEntriesForItem(innerTx, 'todo', localId)
        // Edges of the todo cascade from the row; clean their identity/deferred traces first.
        await cleanupTodoDependenciesForDeletedTodo(innerTx, localId)
      }
      await innerTx.delete(todo_items).where(sql`${todo_items.id} = ${localId}`)
      await innerTx
        .delete(data_entity_map)
        .where(
          sql`${data_entity_map.dataset} = ${DATASET} and ${data_entity_map.local_id} = ${row.localId}`
        )
    })
    for (const entity of entities) {
      await this.apply(tx, { ...entity, op: 'upsert' })
    }
  }

  private async findLocalId(tx: PgliteTransaction, syncId: string): Promise<number | null> {
    const rows = await tx
      .select({ localId: data_entity_map.local_id })
      .from(data_entity_map)
      .where(
        sql`${data_entity_map.dataset} = ${DATASET} and ${data_entity_map.sync_id} = ${syncId}`
      )
      .limit(1)
    const row = rows[0]
    return row ? Number(row.localId) : null
  }
}

export type { DatasetId }
