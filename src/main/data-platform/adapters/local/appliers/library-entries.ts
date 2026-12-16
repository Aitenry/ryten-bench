/**
 * `notes.library-entries` applier: one placement entity per document or todo.
 *
 * A document/todo has exactly one placement (`library_entries` unique per item); the portable
 * entity id is derived deterministically from the item's portable identity
 * (`libraryEntrySyncId(kind, itemId)`), so concurrent creation/moves on different devices converge
 * on one entity per item.
 *
 * Missing references (library, folder, document or todo not yet present locally) defer the entity
 * through the shared `data_deferred_entity` mechanism; `LibraryApplier` and the document/todo
 * appliers replay deferred entries once their references materialise.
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
import { libraryEntrySyncId, type LibraryEntryKind } from './library-entry-identity.ts'
import { LIBRARY_FOLDER_LOCAL_ID_PREFIX } from './library-identity.ts'
import { pruneSnapshotRows } from './snapshot.ts'

const DATASET = 'notes.library-entries' as const

export interface LibraryEntryPayload {
  kind: LibraryEntryKind
  /** Portable `notes.documents` / `notes.todos` id of the placed item. */
  itemId: string
  /** Portable `notes.libraries` id of the owning library. */
  libraryId: string
  /** Portable folder id inside that library, or null for the library root. */
  folderId: string | null
  order: number
}

/** Validates the canonical `notes.library-entries` payload. */
export function parseLibraryEntryPayload(payload: string): LibraryEntryPayload {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    throw new Error('notes.library-entries payload is not valid JSON')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('notes.library-entries payload must be an object')
  }
  const record = raw as Record<string, unknown>
  const kind = record.kind
  if (kind !== 'doc' && kind !== 'todo') {
    throw new Error('notes.library-entries payload: kind must be "doc" or "todo"')
  }
  if (typeof record.itemId !== 'string' || !isUuid(record.itemId)) {
    throw new Error('notes.library-entries payload: itemId must be a UUID')
  }
  if (typeof record.libraryId !== 'string' || !isUuid(record.libraryId)) {
    throw new Error('notes.library-entries payload: libraryId must be a UUID')
  }
  if (record.folderId !== null && (typeof record.folderId !== 'string' || !isUuid(record.folderId))) {
    throw new Error('notes.library-entries payload: folderId must be a UUID or null')
  }
  if (typeof record.order !== 'number' || !Number.isInteger(record.order)) {
    throw new Error('notes.library-entries payload: order must be an integer')
  }
  return {
    kind,
    itemId: record.itemId,
    libraryId: record.libraryId,
    folderId: record.folderId as string | null,
    order: record.order
  }
}

/**
 * Builds the canonical payload for one local entry from already-resolved portable ids; shared by
 * the local write core and the backup exporter so both emit byte-identical payloads.
 */
export function libraryEntryPayload(
  kind: LibraryEntryKind,
  itemId: string,
  libraryId: string,
  folderId: string | null,
  order: number
): LibraryEntryPayload {
  return { kind, itemId, libraryId, folderId, order }
}

async function resolveItemLocalId(
  tx: PgliteTransaction,
  kind: LibraryEntryKind,
  syncId: string
): Promise<number | null> {
  const dataset = kind === 'doc' ? 'notes.documents' : 'notes.todos'
  const table = kind === 'doc' ? 'documents' : 'todo_items'
  const result = await tx.execute(sql`
    select t.id
    from data_entity_map m
    join ${sql.raw(table)} t on t.id::text = m.local_id
    where m.dataset = ${dataset} and m.sync_id = ${syncId} and m.local_id ~ '^[0-9]+$'
    limit 1
  `)
  const row = (result.rows as Array<{ id: number }>)[0]
  return row ? Number(row.id) : null
}

async function resolveLibraryLocalId(
  tx: PgliteTransaction,
  syncId: string
): Promise<number | null> {
  const result = await tx.execute(sql`
    select l.id
    from data_entity_map m
    join libraries l on l.id::text = m.local_id
    where m.dataset = 'notes.libraries' and m.sync_id = ${syncId} and m.local_id ~ '^[0-9]+$'
    limit 1
  `)
  const row = (result.rows as Array<{ id: number }>)[0]
  return row ? Number(row.id) : null
}

async function resolveFolderLocalId(
  tx: PgliteTransaction,
  syncId: string,
  libraryId: number
): Promise<number | null> {
  const result = await tx.execute(sql`
    select f.id
    from data_entity_map m
    join library_folders f
      on m.local_id = ${LIBRARY_FOLDER_LOCAL_ID_PREFIX} || f.id::text
    where m.dataset = 'notes.libraries'
      and m.sync_id = ${syncId}
      and f.library_id = ${libraryId}
    limit 1
  `)
  const row = (result.rows as Array<{ id: number }>)[0]
  return row ? Number(row.id) : null
}

/**
 * Materialises one placement row; returns false when a referenced library/folder/item is not
 * present locally yet (caller defers the entity).
 */
async function materializeLibraryEntry(
  tx: PgliteTransaction,
  entityId: string,
  payload: LibraryEntryPayload
): Promise<boolean> {
  const [itemId, libraryId] = await Promise.all([
    resolveItemLocalId(tx, payload.kind, payload.itemId),
    resolveLibraryLocalId(tx, payload.libraryId)
  ])
  if (itemId === null || libraryId === null) return false
  let folderId: number | null = null
  if (payload.folderId !== null) {
    folderId = await resolveFolderLocalId(tx, payload.folderId, libraryId)
    if (folderId === null) return false
  }

  const itemColumn = payload.kind === 'doc' ? 'document_id' : 'todo_id'
  const mapped = await findEntityMapping(tx, DATASET, entityId)
  let targetId: number | null = null
  if (mapped !== null && !isDeferredLocalId(mapped) && /^\d+$/.test(mapped)) {
    const rows = await tx.execute(sql`
      select id from library_entries where id = ${Number(mapped)} limit 1
    `)
    targetId = (rows.rows as Array<{ id: number }>)[0]?.id ?? null
  }
  if (targetId === null) {
    const existing = await tx.execute(sql`
      select id from library_entries where ${sql.raw(itemColumn)} = ${itemId} limit 1
    `)
    targetId = (existing.rows as Array<{ id: number }>)[0]?.id ?? null
  }

  const documentId = payload.kind === 'doc' ? itemId : null
  const todoId = payload.kind === 'todo' ? itemId : null
  if (targetId !== null) {
    await tx.execute(sql`
      update library_entries
      set library_id = ${libraryId},
          folder_id = ${folderId},
          document_id = ${documentId},
          todo_id = ${todoId},
          sort_order = ${payload.order},
          updated_at = now()
      where id = ${targetId}
    `)
  } else {
    const inserted = await tx.execute(sql`
      insert into library_entries (library_id, folder_id, document_id, todo_id, sort_order)
      values (${libraryId}, ${folderId}, ${documentId}, ${todoId}, ${payload.order})
      returning id
    `)
    targetId = Number((inserted.rows as Array<{ id: number }>)[0].id)
  }

  // Enforce the single-parent invariant: drop any other placement row for the same item.
  const others = await tx.execute(sql`
    select id from library_entries
    where ${sql.raw(itemColumn)} = ${itemId} and id <> ${targetId}
  `)
  for (const row of others.rows as Array<{ id: number }>) {
    await tx.execute(sql`delete from library_entries where id = ${row.id}`)
    const stale = await tx.execute(sql`
      select sync_id from data_entity_map
      where dataset = ${DATASET} and local_id = ${String(row.id)} and sync_id <> ${entityId}
    `)
    for (const staleRow of stale.rows as Array<{ sync_id: string }>) {
      await tx.execute(sql`
        delete from data_entity_map
        where dataset = ${DATASET} and sync_id = ${staleRow.sync_id}
      `)
    }
  }

  await ensureEntityMapping(tx, DATASET, String(targetId), entityId)
  await clearDeferredPayload(tx, DATASET, entityId)
  return true
}

/** Re-points a mapping when the entity previously got deferred. */
async function applyUpsert(
  tx: PgliteTransaction,
  entityId: string,
  payload: string
): Promise<void> {
  const parsed = parseLibraryEntryPayload(payload)
  if (libraryEntrySyncId(parsed.kind, parsed.itemId) !== entityId) {
    throw new Error('notes.library-entries payload does not match the entity id')
  }
  const materialized = await materializeLibraryEntry(tx, entityId, parsed)
  if (!materialized) await deferEntity(tx, DATASET, entityId, payload)
}

async function deleteBySyncId(tx: PgliteTransaction, entityId: string): Promise<void> {
  const mapped = await findEntityMapping(tx, DATASET, entityId)
  if (mapped !== null && /^\d+$/.test(mapped)) {
    await tx.execute(sql`delete from library_entries where id = ${Number(mapped)}`)
  }
  await deleteEntityMapping(tx, DATASET, entityId)
  await clearDeferredPayload(tx, DATASET, entityId)
}

export async function replayDeferredLibraryEntries(tx: PgliteTransaction): Promise<void> {
  const deferred = await listDeferredEntities(tx, DATASET)
  for (const item of deferred) {
    let parsed: LibraryEntryPayload
    try {
      parsed = parseLibraryEntryPayload(item.payload)
    } catch {
      await deleteEntityMapping(tx, DATASET, item.syncId)
      await clearDeferredPayload(tx, DATASET, item.syncId)
      continue
    }
    if (libraryEntrySyncId(parsed.kind, parsed.itemId) !== item.syncId) {
      await deleteEntityMapping(tx, DATASET, item.syncId)
      await clearDeferredPayload(tx, DATASET, item.syncId)
      continue
    }
    await materializeLibraryEntry(tx, item.syncId, parsed)
  }
}

export class LibraryEntriesApplier implements DatasetApplier {
  async apply(tx: PgliteTransaction, change: RemoteChange): Promise<void> {
    if (change.dataset !== DATASET) {
      throw new Error(`LibraryEntriesApplier received ${change.dataset}`)
    }
    if (change.op === 'delete') {
      await deleteBySyncId(tx, change.entityId)
      return
    }
    await applyUpsert(tx, change.entityId, change.payload)
  }

  async replace(
    tx: PgliteTransaction,
    dataset: DatasetId,
    entities: readonly RemoteChange[]
  ): Promise<void> {
    if (dataset !== DATASET) {
      throw new Error(`LibraryEntriesApplier received ${dataset}`)
    }
    await pruneSnapshotRows(tx, DATASET, entities, (innerTx, row) =>
      deleteBySyncId(innerTx, row.syncId)
    )
    for (const entity of entities) {
      await applyUpsert(tx, entity.entityId, entity.payload)
    }
    await replayDeferredLibraryEntries(tx)
  }
}

/**
 * Removes `notes.library-entries` mappings for entries that were cascaded by a document/todo
 * delete applied through another dataset applier (the row is already gone).
 */
export async function cleanupLibraryEntriesForItem(
  tx: PgliteTransaction,
  kind: LibraryEntryKind,
  itemId: number
): Promise<void> {
  const itemColumn = kind === 'doc' ? 'document_id' : 'todo_id'
  const rows = await tx.execute(sql`
    select id from library_entries where ${sql.raw(itemColumn)} = ${itemId}
  `)
  for (const row of rows.rows as Array<{ id: number }>) {
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${DATASET} and local_id = ${String(row.id)}
    `)
  }
}

/**
 * Removes placement rows/mappings (and deferred payloads) belonging to a library that is being
 * deleted through `notes.libraries`. Called before the library row delete cascades.
 */
export async function cleanupLibraryEntriesForLibrary(
  tx: PgliteTransaction,
  libraryId: number,
  librarySyncId: string
): Promise<void> {
  const rows = await tx.execute(sql`
    select id from library_entries where library_id = ${libraryId}
  `)
  for (const row of rows.rows as Array<{ id: number }>) {
    await tx.execute(sql`
      delete from data_entity_map
      where dataset = ${DATASET} and local_id = ${String(row.id)}
    `)
  }
  await tx.execute(sql`
    delete from data_deferred_entity
    where dataset = ${DATASET} and payload::jsonb ->> 'libraryId' = ${librarySyncId}
  `)
}
