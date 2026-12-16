/**
 * Transactional placement + library-entry recording core shared by the notes write modules and
 * the data-platform appliers.
 *
 * Kept free of Electron / ORM imports and extensionless imports so it runs in the plain Node tests.
 * Every document/todo has exactly one `library_entries` row; placement writes optionally record the
 * deterministic `notes.library-entries` outbox entity in the same transaction.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { ChangeRecorder, RecorderTransaction } from '../../../data-platform/app/change-recorder.ts'
import type { LibraryEntryPayload } from '../../../data-platform/adapters/local/appliers/library-entries.ts'
import {
  libraryEntrySyncId,
  type LibraryEntryKind
} from '../../../data-platform/adapters/local/appliers/library-entry-identity.ts'
import { ensureEntityMapping } from '../../../data-platform/adapters/local/appliers/deferred.ts'

export type LibraryTxHandle = {
  execute(query: SQL): Promise<{ rows: unknown[] }>
}

export type ItemPlacementKind = 'document' | 'todo'

export interface PlacementWriteInput {
  libraryId: number
  folderId: number | null
  kind: ItemPlacementKind
  itemId: number
  sortOrder?: number
}

export const DEFAULT_LIBRARY_NAME = 'Library'

function tagsFromColumn(tags: string | null | undefined): string[] {
  if (!tags) return []
  const trimmed = tags.trim()
  if (!trimmed) return []
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    }
  } catch {
    // Legacy comma-separated tag text.
  }
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * Records the canonical `notes.libraries` payload (library metadata + embedded folder tree) for
 * one library row. Runs in the caller's transaction so the tree and its outbox entity commit
 * together.
 */
export async function recordLibraryEntityTx(
  tx: LibraryTxHandle,
  recorder: ChangeRecorder,
  libraryId: number,
  record = true
): Promise<void> {
  if (!record) return
  const library = rowsOf<{ name: string; summary: string | null; sort_order: number | null }>(
    await tx.execute(sql`
      SELECT name, summary, COALESCE(sort_order, 0) AS sort_order
      FROM libraries WHERE id = ${libraryId} LIMIT 1
    `)
  )[0]
  if (!library) return
  const folderRows = rowsOf<{
    id: number
    parent_id: number | null
    name: string
    summary: string | null
    tags: string | null
    image_id: string | null
    sort_order: number | null
  }>(
    await tx.execute(sql`
      SELECT id, parent_id, name, summary, tags, image_id, COALESCE(sort_order, 0) AS sort_order
      FROM library_folders WHERE library_id = ${libraryId}
    `)
  )
  const folderSyncIds = new Map<number, string>()
  for (const folder of folderRows) {
    const id = toNumber(folder.id)
    const { syncId } = await recorder.syncIdFor(
      tx as unknown as RecorderTransaction,
      'notes.libraries',
      `folder:${id}`
    )
    folderSyncIds.set(id, syncId)
  }
  const byId = new Map(folderRows.map((folder) => [toNumber(folder.id), folder]))
  const folders = [...folderRows]
    .sort((left, right) => {
      const order = toNumber(left.sort_order) - toNumber(right.sort_order)
      if (order !== 0) return order
      return (folderSyncIds.get(toNumber(left.id)) ?? '').localeCompare(
        folderSyncIds.get(toNumber(right.id)) ?? ''
      )
    })
    .map((folder) => {
      const id = toNumber(folder.id)
      const parentId = folder.parent_id === null ? null : toNumber(folder.parent_id)
      return {
        id: folderSyncIds.get(id) as string,
        parentId:
          parentId !== null && byId.has(parentId)
            ? (folderSyncIds.get(parentId) as string)
            : null,
        name: folder.name,
        summary: folder.summary,
        tags: tagsFromColumn(folder.tags),
        coverImageId: folder.image_id,
        order: toNumber(folder.sort_order)
      }
    })
  await recorder.recordUpsert(tx as unknown as RecorderTransaction, {
    dataset: 'notes.libraries',
    localId: String(libraryId),
    value: {
      name: library.name,
      summary: library.summary,
      order: toNumber(library.sort_order),
      folders
    },
    baseCursor: 0
  })
}

/** Records the `notes.libraries` tombstone for a library being deleted. */
export async function recordLibraryDeleteTx(
  tx: LibraryTxHandle,
  recorder: ChangeRecorder,
  libraryId: number,
  record = true
): Promise<void> {
  if (!record) return
  await recorder.recordDelete(tx as unknown as RecorderTransaction, {
    dataset: 'notes.libraries',
    localId: String(libraryId),
    baseCursor: 0
  })
}

function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  const candidate = result as { rows?: T[] } | null
  return Array.isArray(candidate?.rows) ? candidate.rows : []
}

function toNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function kindToEntryKind(kind: ItemPlacementKind): LibraryEntryKind {
  return kind === 'document' ? 'doc' : 'todo'
}

function itemColumn(kind: ItemPlacementKind): 'document_id' | 'todo_id' {
  return kind === 'document' ? 'document_id' : 'todo_id'
}

async function assertLibraryExists(tx: LibraryTxHandle, libraryId: number): Promise<void> {
  const rows = rowsOf<{ id: number }>(
    await tx.execute(sql`SELECT id FROM libraries WHERE id = ${libraryId} LIMIT 1`)
  )
  if (rows.length === 0) throw new Error(`library ${libraryId} does not exist`)
}

async function assertFolderInLibrary(
  tx: LibraryTxHandle,
  libraryId: number,
  folderId: number
): Promise<void> {
  const rows = rowsOf<{ id: number }>(
    await tx.execute(sql`
      SELECT id FROM library_folders
      WHERE id = ${folderId} AND library_id = ${libraryId}
      LIMIT 1
    `)
  )
  if (rows.length === 0) {
    throw new Error(`folder ${folderId} does not belong to library ${libraryId}`)
  }
}

/** Ensures at least one library exists; returns the first library id. */
export async function ensureDefaultLibraryTx(
  tx: LibraryTxHandle,
  recorder?: ChangeRecorder,
  record = true
): Promise<number> {
  const existing = rowsOf<{ id: number }>(
    await tx.execute(
      sql`SELECT id FROM libraries ORDER BY COALESCE(sort_order, 0) ASC, id ASC LIMIT 1`
    )
  )
  if (existing.length > 0) return toNumber(existing[0].id)
  const inserted = rowsOf<{ id: number }>(
    await tx.execute(sql`
      INSERT INTO libraries (name, summary, sort_order)
      VALUES (${DEFAULT_LIBRARY_NAME}, NULL, 0)
      RETURNING id
    `)
  )
  if (inserted.length === 0) throw new Error('ensureDefaultLibrary: insert did not return an id')
  const libraryId = toNumber(inserted[0].id)
  if (recorder) await recordLibraryEntityTx(tx, recorder, libraryId, record)
  return libraryId
}

async function nextEntrySortOrder(
  tx: LibraryTxHandle,
  libraryId: number,
  folderId: number | null
): Promise<number> {
  const folderCondition =
    folderId === null ? sql`folder_id IS NULL` : sql`folder_id = ${folderId}`
  const rows = rowsOf<{ max_order: number | null }>(
    await tx.execute(sql`
      SELECT MAX(COALESCE(sort_order, 0)) AS max_order
      FROM library_entries
      WHERE library_id = ${libraryId} AND ${folderCondition}
    `)
  )
  return rows.length === 0 || rows[0].max_order === null ? 0 : toNumber(rows[0].max_order) + 1
}

/**
 * Records the deterministic placement entity for one entry row. The caller's transaction is used
 * so the entry row, its mapping and the outbox append commit together.
 */
export async function recordLibraryEntryUpsertTx(
  tx: LibraryTxHandle,
  recorder: ChangeRecorder,
  entryId: number,
  record = true
): Promise<void> {
  if (!record) return
  const entries = rowsOf<{
    id: number
    kind: 'document' | 'todo'
    item_id: number
    library_id: number
    folder_id: number | null
    sort_order: number | null
  }>(
    await tx.execute(sql`
      SELECT id, library_id, folder_id, sort_order,
             document_id AS doc_id, todo_id,
             CASE WHEN document_id IS NOT NULL THEN 'document' ELSE 'todo' END AS kind,
             COALESCE(document_id, todo_id) AS item_id
      FROM library_entries WHERE id = ${entryId} LIMIT 1
    `)
  )
  const entry = entries[0]
  if (!entry) return
  const itemDataset = entry.kind === 'document' ? 'notes.documents' : 'notes.todos'
  const { syncId: itemSyncId } = await recorder.syncIdFor(
    tx as unknown as RecorderTransaction,
    itemDataset,
    String(entry.item_id)
  )
  const { syncId: librarySyncId } = await recorder.syncIdFor(
    tx as unknown as RecorderTransaction,
    'notes.libraries',
    String(entry.library_id)
  )
  let folderSyncId: string | null = null
  if (entry.folder_id !== null) {
    const mapping = await recorder.syncIdFor(
      tx as unknown as RecorderTransaction,
      'notes.libraries',
      `folder:${entry.folder_id}`
    )
    folderSyncId = mapping.syncId
  }
  const kind = kindToEntryKind(entry.kind)
  const entityId = libraryEntrySyncId(kind, itemSyncId)
  await ensureEntityMapping(
    tx as unknown as RecorderTransaction,
    'notes.library-entries',
    String(entryId),
    entityId
  )
  const value: LibraryEntryPayload = {
    kind,
    itemId: itemSyncId,
    libraryId: librarySyncId,
    folderId: folderSyncId,
    order: entry.sort_order ?? 0
  }
  await recorder.recordUpsert(tx as unknown as RecorderTransaction, {
    dataset: 'notes.library-entries',
    localId: String(entryId),
    value,
    baseCursor: 0
  })
}

/** Records a tombstone for one placement entity (must run before its row is deleted). */
export async function recordLibraryEntryDeleteTx(
  tx: LibraryTxHandle,
  recorder: ChangeRecorder,
  entryId: number,
  record = true
): Promise<void> {
  if (!record) return
  const rows = rowsOf<{
    kind: 'document' | 'todo'
    item_id: number
  }>(
    await tx.execute(sql`
      SELECT CASE WHEN document_id IS NOT NULL THEN 'document' ELSE 'todo' END AS kind,
             COALESCE(document_id, todo_id) AS item_id
      FROM library_entries WHERE id = ${entryId} LIMIT 1
    `)
  )
  const row = rows[0]
  if (!row) return
  const itemDataset = row.kind === 'document' ? 'notes.documents' : 'notes.todos'
  const { syncId: itemSyncId } = await recorder.syncIdFor(
    tx as unknown as RecorderTransaction,
    itemDataset,
    String(row.item_id)
  )
  const kind = kindToEntryKind(row.kind)
  const entityId = libraryEntrySyncId(kind, itemSyncId)
  await ensureEntityMapping(
    tx as unknown as RecorderTransaction,
    'notes.library-entries',
    String(entryId),
    entityId
  )
  await recorder.recordDelete(tx as unknown as RecorderTransaction, {
    dataset: 'notes.library-entries',
    localId: String(entryId),
    baseCursor: 0
  })
}

/** Records a tombstone for the active placement of a document/todo (if any). */
export async function recordEntryDeleteForItemTx(
  tx: LibraryTxHandle,
  recorder: ChangeRecorder,
  kind: ItemPlacementKind,
  itemId: number,
  record = true
): Promise<void> {
  if (!record) return
  const column = itemColumn(kind)
  const rows = rowsOf<{ id: number }>(
    await tx.execute(sql`
      SELECT id FROM library_entries WHERE ${sql.raw(column)} = ${itemId} LIMIT 1
    `)
  )
  for (const row of rows) {
    await recordLibraryEntryDeleteTx(tx, recorder, toNumber(row.id), true)
  }
}

/** Ensures the item has a placement at the default library root; returns the entry id. */
export async function ensureEntryAtRootTx(
  tx: LibraryTxHandle,
  kind: ItemPlacementKind,
  itemId: number,
  recorder?: ChangeRecorder,
  record = true
): Promise<number> {
  const column = itemColumn(kind)
  const existing = rowsOf<{ id: number }>(
    await tx.execute(sql`SELECT id FROM library_entries WHERE ${sql.raw(column)} = ${itemId} LIMIT 1`)
  )
  if (existing.length > 0) return toNumber(existing[0].id)
  const libraryId = await ensureDefaultLibraryTx(tx, recorder, record)
  if (recorder) await ensureLibraryRecordedTx(tx, recorder, libraryId, record)
  const sortOrder = await nextEntrySortOrder(tx, libraryId, null)
  const inserted = rowsOf<{ id: number }>(
    await tx.execute(sql`
      INSERT INTO library_entries (library_id, folder_id, document_id, todo_id, sort_order)
      VALUES (
        ${libraryId},
        NULL,
        ${kind === 'document' ? itemId : null},
        ${kind === 'todo' ? itemId : null},
        ${sortOrder}
      )
      RETURNING id
    `)
  )
  if (inserted.length === 0) throw new Error('ensureEntryAtRootTx: insert did not return an id')
  const entryId = toNumber(inserted[0].id)
  if (recorder) await recordLibraryEntryUpsertTx(tx, recorder, entryId, record)
  return entryId
}

/**
 * Places/moves a document or todo into one library folder (or root). Reuses the item's single
 * placement row when it exists; returns the entry id.
 */
export async function placeEntryTx(
  tx: LibraryTxHandle,
  placement: PlacementWriteInput,
  recorder?: ChangeRecorder,
  record = true
): Promise<number> {
  await assertLibraryExists(tx, placement.libraryId)
  if (placement.folderId !== null) {
    await assertFolderInLibrary(tx, placement.libraryId, placement.folderId)
  }
  if (recorder) await ensureLibraryRecordedTx(tx, recorder, placement.libraryId, record)
  const column = itemColumn(placement.kind)
  const existing = rowsOf<{ id: number }>(
    await tx.execute(
      sql`SELECT id FROM library_entries WHERE ${sql.raw(column)} = ${placement.itemId} LIMIT 1`
    )
  )
  let entryId: number
  if (existing.length > 0) {
    entryId = toNumber(existing[0].id)
    const sortOrder =
      placement.sortOrder ?? (await nextEntrySortOrder(tx, placement.libraryId, placement.folderId))
    await tx.execute(sql`
      UPDATE library_entries
      SET library_id = ${placement.libraryId},
          folder_id = ${placement.folderId},
          sort_order = ${sortOrder},
          updated_at = now()
      WHERE id = ${entryId}
    `)
  } else {
    const sortOrder =
      placement.sortOrder ?? (await nextEntrySortOrder(tx, placement.libraryId, placement.folderId))
    const inserted = rowsOf<{ id: number }>(
      await tx.execute(sql`
        INSERT INTO library_entries (library_id, folder_id, document_id, todo_id, sort_order)
        VALUES (
          ${placement.libraryId},
          ${placement.folderId},
          ${placement.kind === 'document' ? placement.itemId : null},
          ${placement.kind === 'todo' ? placement.itemId : null},
          ${sortOrder}
        )
        RETURNING id
      `)
    )
    if (inserted.length === 0) throw new Error('placeEntryTx: insert did not return an id')
    entryId = toNumber(inserted[0].id)
  }
  if (recorder) await recordLibraryEntryUpsertTx(tx, recorder, entryId, record)
  return entryId
}

/**
 * Ensures a library has been materialized in the outbox at least once (its folder tree and
 * mappings ride on the library entity). The migration-seeded default library has no mapping until
 * the first recorded write touches it.
 */
async function ensureLibraryRecordedTx(
  tx: LibraryTxHandle,
  recorder: ChangeRecorder,
  libraryId: number,
  record: boolean
): Promise<void> {
  if (!record) return
  const mapped = rowsOf<{ sync_id: string }>(
    await tx.execute(sql`
      SELECT sync_id FROM data_entity_map
      WHERE dataset = 'notes.libraries' AND local_id = ${String(libraryId)}
      LIMIT 1
    `)
  )
  if (mapped.length === 0) await recordLibraryEntityTx(tx, recorder, libraryId, true)
}
