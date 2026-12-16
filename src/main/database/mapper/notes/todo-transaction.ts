/**
 * Transactional write core for the `notes.todos` mapper.
 *
 * Kept separate from `todo.ts` so it can be exercised by the plain Node test runner against an
 * in-memory PGlite database (this module imports no Electron / app-global ORM). `todo.ts` supplies
 * the app ORM and the process-wide change recorder; the domain write and its outbox row are
 * committed in one transaction, so a crash can never persist one without the other. `todo.ts` also
 * passes the edition-gated `record` option: a pristine build (no sync engine) writes only the
 * domain row, so `data_change` does not accumulate rows nobody will ever consume.
 *
 * When a write recorded an outbox row it notifies the edition-neutral local-change hook
 * (`data-platform/local-change.ts`) **after** the transaction commits, so the connected sync loop
 * can schedule a debounced push. A pristine build registers no listener, so the notify is a no-op.
 *
 * The recorded value mirrors the `notes.todos` payload contract parsed by `TodoApplier`
 * (`data-platform/adapters/local/appliers/todos.ts`), built from the exact row that was written
 * (the database may fill `created_at` / `updated_at` / `started_at` / `completed_at` itself).
 */
import { eq, sql } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { todo_items } from '../../schema/notes/todo.ts'
import type { Orm } from '../../orm'
import type { ChangeRecorder } from '../../../data-platform/app/change-recorder.ts'
import type { TodoPayload } from '../../../data-platform/adapters/local/appliers/todos.ts'
import { cleanupTodoDependenciesForDeletedTodo } from '../../../data-platform/adapters/local/appliers/todo-dependencies.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import {
  ensureEntryAtRootTx,
  placeEntryTx,
  recordEntryDeleteForItemTx
} from './library-placement-tx.ts'
import { saveImageInTransaction } from './image-transaction.ts'
import { tagsFromColumn } from './document-transaction.ts'

const DATASET = 'notes.todos' as const

/** Row shape of `todo_items` (kept local so the mapper can keep exporting its own alias). */
type TodoRow = typeof todo_items.$inferSelect

/** New todo fields accepted by `addTodoItemTx`; metadata columns are optional for legacy callers. */
export type TodoItemWriteInput = Omit<
  TodoRow,
  'id' | 'created_at' | 'updated_at' | 'summary' | 'tags' | 'image_id'
> & {
  summary?: string | null
  tags?: string | null
  image?: string | null
}

/** Update fields accepted by `updateTodoItemTx`; `image` is a data URL saved as a cover row. */
export type TodoItemWriteUpdate = Partial<Omit<TodoRow, 'id' | 'created_at'>> & {
  image?: string | null
}

/** Maps a persisted row to the canonical `notes.todos` payload (snake_case -> camelCase). */
export function todoPayloadFromRow(row: TodoRow): TodoPayload {
  return {
    title: row.title,
    content: row.content,
    summary: row.summary,
    tags: tagsFromColumn(row.tags),
    imageId: row.image_id ?? null,
    dueDate: row.due_date,
    priority: row.priority ?? 0,
    status: row.status ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    completedAt: row.completed_at
  }
}

/**
 * Inserts a todo inside its own transaction and records the outbox row in that same transaction.
 *
 * `options.record` defaults to `true`; the mapper passes the process-wide `recordingEnabled` so a
 * pristine build skips the outbox append while the domain insert still commits.
 */
export async function addTodoItemTx(
  db: Orm,
  recorder: ChangeRecorder,
  todoItem: TodoItemWriteInput,
  options: {
    record?: boolean
    /** Unified-library placement for items created inside a library folder. */
    placement?: { libraryId: number; folderId: number | null }
  } = {}
): Promise<number> {
  let recorded = false
  const id = await db.transaction(async (tx) => {
    const { title, content, summary, tags, due_date, priority, status, started_at, image } =
      todoItem
    const imageId = await saveImageInTransaction(tx, recorder, image ?? null, options)
    const rows = await tx
      .insert(todo_items)
      .values({
        title,
        content,
        summary: summary ?? null,
        tags: tags ?? null,
        image_id: imageId,
        due_date,
        priority,
        status,
        started_at
      })
      .returning()
    const row = rows[0]
    if (!row) throw new Error('addTodoItem: insert did not return a row')
    if (options.placement) {
      await placeEntryTx(
        tx,
        {
          libraryId: options.placement.libraryId,
          folderId: options.placement.folderId,
          kind: 'todo',
          itemId: row.id
        },
        recorder,
        options.record !== false
      )
    } else {
      // Content created through legacy channels or AI tools stays visible in the unified library.
      await ensureEntryAtRootTx(tx, 'todo', row.id, recorder, options.record !== false)
    }
    if (options.record !== false) {
      await recorder.recordUpsert(tx, {
        dataset: DATASET,
        localId: String(row.id),
        value: todoPayloadFromRow(row),
        baseCursor: 0
      })
      recorded = true
    }
    return row.id
  })
  // Notify only after the commit: a rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
  return id
}

/**
 * Updates a todo inside its own transaction and records the outbox row in that same transaction.
 * Returns `false` (and records nothing) when no row matched, preserving the old return contract.
 * `options.record` defaults to `true`; the mapper passes the edition-gated `recordingEnabled`.
 */
export async function updateTodoItemTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  updates: TodoItemWriteUpdate,
  options: { record?: boolean } = {}
): Promise<boolean> {
  let recorded = false
  const updated = await db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: todo_items.id })
      .from(todo_items)
      .where(eq(todo_items.id, id))
      .limit(1)
    if (existing.length === 0) return false

    // PgUpdateSetSource allows each field to hold either a literal value or a SQL expression (e.g. now())
    const patch: PgUpdateSetSource<typeof todo_items> = {}

    if (updates.title !== undefined) patch.title = updates.title
    if (updates.content !== undefined) patch.content = updates.content
    if (updates.summary !== undefined) patch.summary = updates.summary
    if (updates.tags !== undefined) patch.tags = updates.tags
    if (updates.image !== undefined) {
      const imageId = await saveImageInTransaction(tx, recorder, updates.image, options)
      patch.image_id = imageId
    } else if (updates.image_id !== undefined) {
      patch.image_id = updates.image_id
    }
    if (updates.due_date !== undefined) patch.due_date = updates.due_date
    if (updates.priority !== undefined) patch.priority = updates.priority
    if (updates.status !== undefined) {
      patch.status = updates.status
      // Timestamps advance/roll back with status (fix: (1) when status=1, a caller passing started_at also set the same column, which made the whole UPDATE fail; (2) rolling the status back left stale timestamps, so the frontend's timestamp-based status check was wrong)
      if (updates.status === 2) {
        patch.completed_at = sql`now()`
      } else if (updates.completed_at === undefined) {
        patch.completed_at = null
      }
      if (updates.status === 1) {
        if (updates.started_at === undefined) patch.started_at = sql`now()`
      } else if (updates.started_at === undefined) {
        patch.started_at = null
      }
    }
    if (updates.started_at !== undefined) patch.started_at = updates.started_at
    // Same as the previous implementation: updated_at is always refreshed unless explicitly provided (which made the old "no fields to update" early-exit branch unreachable)
    patch.updated_at = updates.updated_at !== undefined ? updates.updated_at : sql`now()`

    // The returned row is the exact state that was written (including database-generated timestamps).
    const updated = await tx.update(todo_items).set(patch).where(eq(todo_items.id, id)).returning()
    const row = updated[0]
    if (!row) return false

    if (options.record !== false) {
      await recorder.recordUpsert(tx, {
        dataset: DATASET,
        localId: String(row.id),
        value: todoPayloadFromRow(row),
        baseCursor: 0
      })
      recorded = true
    }
    return true
  })
  if (recorded) notifyLocalChange()
  return updated
}

/**
 * Deletes a todo inside its own transaction and records the outbox tombstone in that same
 * transaction. Returns `false` (and records nothing) when no row matched.
 * `options.record` defaults to `true`; the mapper passes the edition-gated `recordingEnabled`.
 */
/** Deletes one todo inside an existing transaction (shared by deleteTodoItemTx and library deletes). */
export async function deleteTodoInTx(
  tx: Pick<Orm, 'execute'> & {
    delete?: Orm['delete']
  },
  recorder: ChangeRecorder,
  id: number,
  options: { record?: boolean } = {}
): Promise<boolean> {
  const record = options.record !== false
  await recordEntryDeleteForItemTx(tx as never, recorder, 'todo', id, record)
  await cleanupTodoDependenciesForDeletedTodo(tx as never, id)
  const rows = await tx.execute(sql`delete from todo_items where id = ${id} returning id`)
  if (rows.rows.length === 0) return false
  if (record) {
    await recorder.recordDelete(tx as never, {
      dataset: DATASET,
      localId: String(id),
      baseCursor: 0
    })
  }
  return true
}

export async function deleteTodoItemTx(
  db: Orm,
  recorder: ChangeRecorder,
  id: number,
  options: { record?: boolean } = {}
): Promise<boolean> {
  let recorded = false
  const deleted = await db.transaction(async (tx) =>
    deleteTodoInTx(tx, recorder, id, options)
  )
  if (deleted && options.record !== false) recorded = true
  if (recorded) notifyLocalChange()
  return deleted
}
