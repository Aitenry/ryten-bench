/**
 * Pure DB core for the unified multi-library model.
 *
 * Kept free of Electron / app-global ORM imports so the offline suite can exercise it against an
 * in-memory PGlite database (see tests/notes-library-refactor.test.mts). The mapper in `library.ts`
 * wraps these functions with `withOrm`, logging and the change recorder where needed.
 *
 * Raw SQL is used deliberately for the same reason the other notes transaction modules use it:
 * the notes schema modules use extensionless relative imports that plain Node cannot resolve.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type { ChangeRecorder } from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { saveImageInTransaction, deleteImageInTransaction } from './image-transaction.ts'
import { saveImageRow } from './image-write.ts'
import { cleanupDeletedDocumentIndex, deleteDocInTx } from './document-transaction.ts'
import { deleteTodoInTx } from './todo-transaction.ts'
import {
  DEFAULT_LIBRARY_NAME,
  ensureDefaultLibraryTx,
  ensureEntryAtRootTx,
  placeEntryTx,
  recordLibraryDeleteTx,
  recordLibraryEntityTx,
  recordLibraryEntryDeleteTx,
  recordLibraryEntryUpsertTx,
  type LibraryTxHandle
} from './library-placement-tx.ts'

export { DEFAULT_LIBRARY_NAME, ensureEntryAtRootTx, placeEntryTx }

type ExecuteHandle = Pick<Orm, 'execute'>

/** Minimal result-shape adapter: PGlite returns `{ rows }`, Drizzle wrappers may return arrays. */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  const candidate = result as { rows?: T[] } | null
  return Array.isArray(candidate?.rows) ? candidate.rows : []
}

function toNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** Optional transaction context for library/folder/entry mutations. */
export interface LibraryWriteContext {
  recorder?: ChangeRecorder
  record?: boolean
}

const NOOP_RECORDER = {
  syncIdFor: async () => ({
    syncId: '00000000-0000-4000-8000-000000000000',
    created: true
  }),
  recordUpsert: async () => undefined,
  recordUpsertPayload: async () => undefined,
  recordDelete: async () => undefined
} as unknown as ChangeRecorder

function writeRecordFlag(ctx?: LibraryWriteContext): boolean {
  return Boolean(ctx?.recorder) && ctx?.record !== false
}

export interface LibraryRow {
  id: number
  name: string
  summary: string | null
  sort_order: number
  created_at: string | null
  updated_at: string | null
  folder_count: number
  item_count: number
}

export interface LibraryFolderRow {
  id: number
  library_id: number
  parent_id: number | null
  name: string
  summary: string | null
  tags: string | null
  image_id: string | null
  sort_order: number
  created_at: string | null
  updated_at: string | null
  /** Cover image data URL (folder cover). */
  image: string | null
}

export interface LibraryItemRow {
  entry_id: number
  library_id: number
  folder_id: number | null
  sort_order: number
  kind: 'doc' | 'todo'
  item_id: number
  title: string
  summary: string | null
  tags: string | null
  created_at: string | null
  updated_at: string | null
  word_count: number
  /** Cover thumbnail/data URL for documents and todos; null when no cover is set. */
  cover: string | null
  /** Todo-only fields (null on documents). */
  status: number | null
  due_date: string | null
  priority: number | null
  content: string | null
  started_at: string | null
  completed_at: string | null
}

export interface LibrarySnapshot {
  library: LibraryRow
  folders: LibraryFolderRow[]
  entries: LibraryItemRow[]
}

export interface LibraryItemLocation {
  library_id: number
  folder_id: number | null
  kind: 'doc' | 'todo'
  item_id: number
}

export interface EntryPlacement {
  libraryId: number
  folderId: number | null
  kind: 'document' | 'todo'
  itemId: number
  sortOrder?: number
}

export interface FolderInput {
  libraryId: number
  parentId: number | null
  name: string
  summary?: string | null
  tags?: string | null
  image?: string | null
  sortOrder?: number
}

export interface FolderUpdates {
  name?: string
  summary?: string | null
  tags?: string | null
  image?: string | null
  parentId?: number | null
  sortOrder?: number
}

export interface EntryMoveInput {
  libraryId: number
  folderId: number | null
  sortOrder?: number
}

export interface PlacementInput {
  libraryId: number
  folderId: number | null
  kind: 'doc' | 'todo'
  itemId: number
  sortOrder?: number
}

export interface FolderPathNode {
  id: number
  name: string
}

export interface FolderPathResolution {
  library_id: number
  folder_id: number | null
  folder_path: string
  path: FolderPathNode[]
}

export interface FolderContext {
  library: { id: number; name: string }
  folder: {
    id: number
    library_id: number
    parent_id: number | null
    name: string
    summary: string | null
    tags: string | null
    sort_order: number
    created_at: string | null
    updated_at: string | null
  }
  path: FolderPathNode[]
  folder_path: string
}

export interface LibraryLocationInfo {
  item_id: number
  library_id: number
  library_name: string
  folder_id: number | null
  folder_path: string
  /** Human-readable `Library / Folder / Subfolder` path used by AI tool results. */
  path_label: string
}

export interface LibraryTreeFolder {
  id: number
  library_id: number
  parent_id: number | null
  name: string
  summary: string | null
  tags: string | null
  sort_order: number
  created_at: string | null
  updated_at: string | null
}

export interface LibraryTreeEntry {
  entry_id: number
  library_id: number
  folder_id: number | null
  kind: 'doc' | 'todo'
  item_id: number
  title: string
  summary: string | null
  tags: string | null
  status: number | null
  priority: number | null
  due_date: string | null
  updated_at: string | null
}

export interface LibraryTree {
  library: { id: number; name: string; summary: string | null }
  folders: LibraryTreeFolder[]
  entries: LibraryTreeEntry[]
}

/** Create the default library when no library exists yet; returns the first library id. */
export async function ensureDefaultLibrary(db: ExecuteHandle): Promise<number> {
  return ensureDefaultLibraryTx(db as unknown as LibraryTxHandle)
}

async function assertLibraryExists(db: ExecuteHandle, libraryId: number): Promise<void> {
  const row = rowsOf<{ id: number }>(
    await db.execute(sql`SELECT id FROM libraries WHERE id = ${libraryId} LIMIT 1`)
  )[0]
  if (!row) throw new Error(`library ${libraryId} does not exist`)
}

async function assertFolderInLibrary(
  db: ExecuteHandle,
  folderId: number | null,
  libraryId: number
): Promise<void> {
  if (folderId === null) return
  const row = rowsOf<{ id: number }>(
    await db.execute(
      sql`SELECT id FROM library_folders WHERE id = ${folderId} AND library_id = ${libraryId} LIMIT 1`
    )
  )[0]
  if (!row) throw new Error(`folder ${folderId} does not belong to library ${libraryId}`)
}

async function nextSiblingSortOrder(
  db: ExecuteHandle,
  libraryId: number,
  folderId: number | null,
  excludeEntryId?: number
): Promise<number> {
  const folderCondition = folderId === null ? sql`folder_id IS NULL` : sql`folder_id = ${folderId}`
  const excludeCondition =
    excludeEntryId === undefined ? sql`` : sql`AND id <> ${excludeEntryId}`
  const row = rowsOf<{ max_order: number | null }>(
    await db.execute(
      sql`SELECT MAX(COALESCE(sort_order, 0)) AS max_order FROM library_entries
          WHERE library_id = ${libraryId} AND ${folderCondition} ${excludeCondition}`
    )
  )[0]
  return row?.max_order == null ? 0 : toNumber(row.max_order) + 1
}

/* ─────────────────────────── Libraries ─────────────────────────── */

export async function listLibraries(db: Orm): Promise<LibraryRow[]> {
  const rows = rowsOf<LibraryRow>(
    await db.execute(
      sql`SELECT
        l.id,
        l.name,
        l.summary,
        COALESCE(l.sort_order, 0) AS sort_order,
        l.created_at::text AS created_at,
        l.updated_at::text AS updated_at,
        (SELECT COUNT(*)::int FROM library_folders f WHERE f.library_id = l.id) AS folder_count,
        (SELECT COUNT(*)::int FROM library_entries e WHERE e.library_id = l.id) AS item_count
      FROM libraries l
      ORDER BY COALESCE(l.sort_order, 0) ASC, l.id ASC`
    )
  )
  return rows.map((row) => ({
    ...row,
    id: toNumber(row.id),
    sort_order: toNumber(row.sort_order),
    folder_count: toNumber(row.folder_count),
    item_count: toNumber(row.item_count)
  }))
}

export async function getLibrarySnapshot(
  db: ExecuteHandle,
  libraryId: number
): Promise<LibrarySnapshot | null> {
  const libraryRows = rowsOf<LibraryRow>(
    await db.execute(
      sql`SELECT
        l.id,
        l.name,
        l.summary,
        COALESCE(l.sort_order, 0) AS sort_order,
        l.created_at::text AS created_at,
        l.updated_at::text AS updated_at,
        (SELECT COUNT(*)::int FROM library_folders f WHERE f.library_id = l.id) AS folder_count,
        (SELECT COUNT(*)::int FROM library_entries e WHERE e.library_id = l.id) AS item_count
      FROM libraries l WHERE l.id = ${libraryId} LIMIT 1`
    )
  )
  const library = libraryRows[0]
  if (!library) return null

  const folderRows = rowsOf<LibraryFolderRow>(
    await db.execute(
      sql`SELECT
        f.id,
        f.library_id,
        f.parent_id,
        f.name,
        f.summary,
        f.tags,
        f.image_id,
        COALESCE(f.sort_order, 0) AS sort_order,
        f.created_at::text AS created_at,
        f.updated_at::text AS updated_at,
        img.data AS image
      FROM library_folders f
      LEFT JOIN images img ON img.id = f.image_id
      WHERE f.library_id = ${libraryId}
      ORDER BY COALESCE(f.sort_order, 0) ASC, f.id ASC`
    )
  ).map((row): LibraryFolderRow => ({
    ...row,
    id: toNumber(row.id),
    library_id: toNumber(row.library_id),
    parent_id: row.parent_id == null ? null : toNumber(row.parent_id),
    sort_order: toNumber(row.sort_order)
  }))

  const entryRows = rowsOf<LibraryItemRow>(
    await db.execute(
      sql`SELECT * FROM (
        SELECT
          e.id AS entry_id,
          e.library_id,
          e.folder_id,
          COALESCE(e.sort_order, 0) AS sort_order,
          'doc' AS kind,
          d.id AS item_id,
          d.title,
          d.summary,
          d.tags,
          d.created_at::text AS created_at,
          d.updated_at::text AS updated_at,
          COALESCE(LENGTH(dc.content), 0)::int AS word_count,
          img.data AS cover,
          NULL::int AS status,
          NULL::text AS due_date,
          NULL::int AS priority,
          NULL::text AS content,
          NULL::text AS started_at,
          NULL::text AS completed_at
        FROM library_entries e
        JOIN documents d ON d.id = e.document_id
        LEFT JOIN documents_content dc ON dc.doc_id = d.id
        LEFT JOIN images img ON img.id = dc.image_id
        WHERE e.library_id = ${libraryId} AND e.document_id IS NOT NULL
        UNION ALL
        SELECT
          e.id AS entry_id,
          e.library_id,
          e.folder_id,
          COALESCE(e.sort_order, 0) AS sort_order,
          'todo' AS kind,
          t.id AS item_id,
          t.title,
          t.summary,
          t.tags,
          t.created_at::text AS created_at,
          t.updated_at::text AS updated_at,
          COALESCE(LENGTH(t.content), 0)::int AS word_count,
          img.data AS cover,
          COALESCE(t.status, 0) AS status,
          t.due_date::text AS due_date,
          COALESCE(t.priority, 0) AS priority,
          t.content,
          t.started_at::text AS started_at,
          t.completed_at::text AS completed_at
        FROM library_entries e
        JOIN todo_items t ON t.id = e.todo_id
        LEFT JOIN images img ON img.id = t.image_id
        WHERE e.library_id = ${libraryId} AND e.todo_id IS NOT NULL
      ) items
      ORDER BY items.folder_id NULLS FIRST, items.sort_order ASC, items.entry_id ASC`
    )
  ).map((row): LibraryItemRow => ({
    ...row,
    entry_id: toNumber(row.entry_id),
    library_id: toNumber(row.library_id),
    folder_id: row.folder_id == null ? null : toNumber(row.folder_id),
    sort_order: toNumber(row.sort_order),
    item_id: toNumber(row.item_id),
    word_count: toNumber(row.word_count),
    status: row.status == null ? null : toNumber(row.status),
    priority: row.priority == null ? null : toNumber(row.priority),
    kind: row.kind === 'todo' ? 'todo' : 'doc'
  }))

  return {
    library: {
      ...library,
      id: toNumber(library.id),
      sort_order: toNumber(library.sort_order),
      folder_count: toNumber(library.folder_count),
      item_count: toNumber(library.item_count)
    },
    folders: folderRows,
    entries: entryRows
  }
}

export async function addLibrary(
  db: Orm,
  input: { name: string; summary?: string | null },
  ctx?: LibraryWriteContext
): Promise<number> {
  const name = input.name?.trim()
  if (!name) throw new Error('addLibrary: name is required')
  const recorded = writeRecordFlag(ctx)
  const id = await db.transaction(async (tx) => {
    const result = await tx.execute(
      sql`INSERT INTO libraries (name, summary, sort_order)
          VALUES (
            ${name},
            ${input.summary?.trim() || null},
            (SELECT COALESCE(MAX(COALESCE(sort_order, 0)), -1) + 1 FROM libraries)
          )
          RETURNING id`
    )
    const inserted = rowsOf<{ id: number }>(result)[0]
    if (!inserted) throw new Error('addLibrary: insert did not return an id')
    const libraryId = toNumber(inserted.id)
    if (ctx?.recorder) await recordLibraryEntityTx(tx as never, ctx.recorder, libraryId, recorded)
    return libraryId
  })
  if (recorded) notifyLocalChange()
  return id
}

export async function updateLibrary(
  db: Orm,
  id: number,
  updates: { name?: string; summary?: string | null; sortOrder?: number },
  ctx?: LibraryWriteContext
): Promise<boolean> {
  const recorded = writeRecordFlag(ctx)
  const updated = await db.transaction(async (tx) => {
    const current = rowsOf<{ name: string; summary: string | null; sort_order: number }>(
      await tx.execute(
        sql`SELECT name, summary, COALESCE(sort_order, 0) AS sort_order FROM libraries WHERE id = ${id} LIMIT 1`
      )
    )[0]
    if (!current) return false
    const nextName = updates.name !== undefined ? updates.name.trim() : current.name
    if (!nextName) throw new Error('updateLibrary: name cannot be empty')
    const nextSummary =
      updates.summary !== undefined ? updates.summary?.trim() || null : current.summary
    const nextSort =
      updates.sortOrder !== undefined ? updates.sortOrder : toNumber(current.sort_order)
    await tx.execute(
      sql`UPDATE libraries
          SET name = ${nextName}, summary = ${nextSummary}, sort_order = ${nextSort}, updated_at = now()
          WHERE id = ${id}`
    )
    if (ctx?.recorder) await recordLibraryEntityTx(tx as never, ctx.recorder, id, recorded)
    return true
  })
  if (updated && recorded) notifyLocalChange()
  return updated
}

async function saveFolderImageId(
  tx: ExecuteHandle,
  ctx: LibraryWriteContext | undefined,
  image: string | null,
  record: boolean
): Promise<string | null> {
  if (ctx?.recorder) {
    return saveImageInTransaction(tx as never, ctx.recorder, image, { record })
  }
  return saveImageRow(tx as never, image)
}

async function cleanupFolderImage(
  tx: ExecuteHandle,
  ctx: LibraryWriteContext | undefined,
  imageId: string | null,
  record: boolean
): Promise<void> {
  if (!imageId || !ctx?.recorder) return
  try {
    await deleteImageInTransaction(tx as never, ctx.recorder, imageId, { record })
  } catch {
    // A referenced image is kept by the image transaction; cleanup is best-effort.
  }
}

/**
 * Delete a library and all content it owns (documents, todos, folders and placements).
 * The last remaining library cannot be deleted.
 */
export async function deleteLibrary(
  db: Orm,
  id: number,
  ctx?: LibraryWriteContext
): Promise<boolean> {
  const recorder = ctx?.recorder ?? NOOP_RECORDER
  const record = writeRecordFlag(ctx)
  const result = await db.transaction(async (tx) => {
    const libraries = rowsOf<{ id: number }>(await tx.execute(sql`SELECT id FROM libraries`))
    if (libraries.length <= 1 || !libraries.some((row) => toNumber(row.id) === id)) {
      return { ok: false, docIds: [] as number[] }
    }

    const docRows = rowsOf<{ document_id: number | null }>(
      await tx.execute(
        sql`SELECT document_id FROM library_entries WHERE library_id = ${id} AND document_id IS NOT NULL`
      )
    )
    const todoRows = rowsOf<{ todo_id: number | null }>(
      await tx.execute(
        sql`SELECT todo_id FROM library_entries WHERE library_id = ${id} AND todo_id IS NOT NULL`
      )
    )
    const docIds = docRows
      .map((row) => row.document_id)
      .filter((value): value is number => value != null)
      .map((value) => toNumber(value))
    const todoIds = todoRows
      .map((row) => row.todo_id)
      .filter((value): value is number => value != null)
      .map((value) => toNumber(value))

    for (const docId of docIds) {
      await deleteDocInTx(tx as never, recorder, docId, { record })
    }
    for (const todoId of todoIds) {
      await deleteTodoInTx(tx as never, recorder, todoId, { record })
    }
    await tx.execute(sql`
      DELETE FROM data_entity_map
      WHERE dataset = 'notes.libraries'
        AND local_id IN (
          SELECT 'folder:' || id::text FROM library_folders WHERE library_id = ${id}
        )
    `)
    // Folders and any remaining placements cascade with the library row.
    await tx.execute(sql`DELETE FROM libraries WHERE id = ${id}`)
    if (ctx?.recorder) await recordLibraryDeleteTx(tx as never, recorder, id, record)
    return { ok: true, docIds }
  })
  if (result.ok) {
    if (record) notifyLocalChange()
    for (const docId of result.docIds) {
      try {
        await cleanupDeletedDocumentIndex(docId)
      } catch {
        // Best-effort retrieval index cleanup after the commit.
      }
    }
  }
  return result.ok
}

/* ─────────────────────────── Folders ─────────────────────────── */

export async function addFolder(
  db: Orm,
  input: FolderInput,
  ctx?: LibraryWriteContext
): Promise<number> {
  const name = input.name?.trim()
  if (!name) throw new Error('addFolder: name is required')
  const recorded = writeRecordFlag(ctx)
  const id = await db.transaction(async (tx) => {
    await assertLibraryExists(tx, input.libraryId)
    await assertFolderInLibrary(tx, input.parentId, input.libraryId)
    let sortOrder = input.sortOrder
    if (sortOrder === undefined) {
      const parentCondition =
        input.parentId === null ? sql`parent_id IS NULL` : sql`parent_id = ${input.parentId}`
      const row = rowsOf<{ max_order: number | null }>(
        await tx.execute(
          sql`SELECT MAX(COALESCE(sort_order, 0)) AS max_order FROM library_folders
              WHERE library_id = ${input.libraryId} AND ${parentCondition}`
        )
      )[0]
      sortOrder = row?.max_order == null ? 0 : toNumber(row.max_order) + 1
    }
    const imageId =
      input.image !== undefined
        ? await saveFolderImageId(tx as never, ctx, input.image ?? null, recorded)
        : null
    const inserted = rowsOf<{ id: number }>(
      await tx.execute(
        sql`INSERT INTO library_folders (library_id, parent_id, name, summary, tags, image_id, sort_order)
            VALUES (${input.libraryId}, ${input.parentId}, ${name}, ${input.summary?.trim() || null}, ${input.tags ?? null}, ${imageId}, ${sortOrder})
            RETURNING id`
      )
    )[0]
    if (!inserted) throw new Error('addFolder: insert did not return an id')
    if (ctx?.recorder) {
      await recordLibraryEntityTx(tx as never, ctx.recorder, input.libraryId, recorded)
    }
    return toNumber(inserted.id)
  })
  if (recorded) notifyLocalChange()
  return id
}

async function folderDescendantIds(db: ExecuteHandle, folderId: number): Promise<Set<number>> {
  const rows = rowsOf<{ id: number }>(
    await db.execute(
      sql`WITH RECURSIVE descendants AS (
        SELECT id FROM library_folders WHERE id = ${folderId}
        UNION ALL
        SELECT f.id FROM library_folders f JOIN descendants d ON f.parent_id = d.id
      )
      SELECT id FROM descendants`
    )
  )
  return new Set(rows.map((row) => toNumber(row.id)))
}

export async function updateFolder(
  db: Orm,
  id: number,
  updates: FolderUpdates,
  ctx?: LibraryWriteContext
): Promise<boolean> {
  const recorded = writeRecordFlag(ctx)
  const updated = await db.transaction(async (tx) => {
    const current = rowsOf<{
      id: number
      library_id: number
      parent_id: number | null
      name: string
      summary: string | null
      tags: string | null
      image_id: string | null
      sort_order: number
    }>(
      await tx.execute(
        sql`SELECT id, library_id, parent_id, name, summary, tags, image_id, COALESCE(sort_order, 0) AS sort_order
            FROM library_folders WHERE id = ${id} LIMIT 1`
      )
    )[0]
    if (!current) return false
    const nextName = updates.name !== undefined ? updates.name.trim() : current.name
    if (!nextName) throw new Error('updateFolder: name cannot be empty')
    const nextSummary =
      updates.summary !== undefined ? updates.summary?.trim() || null : current.summary
    const nextTags = updates.tags !== undefined ? updates.tags : current.tags
    const nextSort = updates.sortOrder !== undefined ? updates.sortOrder : toNumber(current.sort_order)
    const nextImage =
      updates.image !== undefined
        ? await saveFolderImageId(tx as never, ctx, updates.image ?? null, recorded)
        : current.image_id
    let nextParent = current.parent_id
    if (updates.parentId !== undefined && updates.parentId !== current.parent_id) {
      await assertFolderInLibrary(tx, updates.parentId, toNumber(current.library_id))
      if (updates.parentId !== null) {
        const descendants = await folderDescendantIds(tx, id)
        if (descendants.has(updates.parentId)) {
          throw new Error('updateFolder: cannot move a folder into itself or a descendant')
        }
      }
      nextParent = updates.parentId
    }
    await tx.execute(
      sql`UPDATE library_folders
          SET name = ${nextName},
              summary = ${nextSummary},
              tags = ${nextTags},
              image_id = ${nextImage},
              parent_id = ${nextParent},
              sort_order = ${nextSort},
              updated_at = now()
          WHERE id = ${id}`
    )
    if (ctx?.recorder) {
      await recordLibraryEntityTx(tx as never, ctx.recorder, toNumber(current.library_id), recorded)
    }
    return true
  })
  if (updated && recorded) notifyLocalChange()
  return updated
}

export interface DeleteFolderOptions {
  /** Delete the entire folder subtree together with all documents and todos inside it. */
  deleteContents?: boolean
}

/**
 * Delete one folder.
 *
 * Default (`deleteContents` false): preserve content by re-parenting direct child folders and
 * moving direct entries to the deleted folder's parent; nested subfolders stay intact.
 *
 * `deleteContents` true: permanently delete the whole folder subtree and every document/todo
 * placed anywhere inside it.
 */
export async function deleteFolder(
  db: Orm,
  id: number,
  options: DeleteFolderOptions = {},
  ctx?: LibraryWriteContext
): Promise<boolean> {
  const recorder = ctx?.recorder ?? NOOP_RECORDER
  const record = writeRecordFlag(ctx)
  const result = await db.transaction(async (tx) => {
    const folder = rowsOf<{
      id: number
      library_id: number
      parent_id: number | null
      image_id: string | null
    }>(
      await tx.execute(
        sql`SELECT id, library_id, parent_id, image_id FROM library_folders WHERE id = ${id} LIMIT 1`
      )
    )[0]
    if (!folder) return { ok: false, docIds: [] as number[] }
    const libraryId = toNumber(folder.library_id)
    if (options.deleteContents) {
      const folderIds = [...(await folderDescendantIds(tx, id))]
      if (folderIds.length > 0) {
        const folderList = sql.join(
          folderIds.map((folderId) => sql`${folderId}`),
          sql`, `
        )
        const folderImages = rowsOf<{ image_id: string | null }>(
          await tx.execute(
            sql`SELECT image_id FROM library_folders WHERE id IN (${folderList}) AND image_id IS NOT NULL`
          )
        )
        const entries = rowsOf<{ document_id: number | null; todo_id: number | null }>(
          await tx.execute(
            sql`SELECT document_id, todo_id FROM library_entries WHERE folder_id IN (${folderList})`
          )
        )
        const docIds = entries
          .map((entry) => (entry.document_id == null ? null : toNumber(entry.document_id)))
          .filter((value): value is number => value != null)
        const todoIds = entries
          .map((entry) => (entry.todo_id == null ? null : toNumber(entry.todo_id)))
          .filter((value): value is number => value != null)
        for (const docId of docIds) {
          await deleteDocInTx(tx as never, recorder, docId, { record })
        }
        for (const todoId of todoIds) {
          await deleteTodoInTx(tx as never, recorder, todoId, { record })
        }
        await tx.execute(sql`DELETE FROM library_entries WHERE folder_id IN (${folderList})`)
        await tx.execute(sql`
          DELETE FROM data_entity_map
          WHERE dataset = 'notes.libraries'
            AND local_id IN (
              SELECT 'folder:' || id::text FROM library_folders WHERE id IN (${folderList})
            )
        `)
        await tx.execute(sql`DELETE FROM library_folders WHERE id IN (${folderList})`)
        for (const row of folderImages) {
          await cleanupFolderImage(tx as never, ctx, row.image_id, record)
        }
        if (ctx?.recorder) {
          await recordLibraryEntityTx(tx as never, ctx.recorder, libraryId, record)
        }
        return { ok: true, docIds }
      }
      return { ok: true, docIds: [] as number[] }
    }
    const parentId = folder.parent_id == null ? null : toNumber(folder.parent_id)
    const movedEntryIds = rowsOf<{ id: number }>(
      await tx.execute(sql`SELECT id FROM library_entries WHERE folder_id = ${id}`)
    ).map((row) => toNumber(row.id))
    await tx.execute(
      sql`UPDATE library_folders SET parent_id = ${parentId}, updated_at = now() WHERE parent_id = ${id}`
    )
    await tx.execute(
      sql`UPDATE library_entries SET folder_id = ${parentId}, updated_at = now() WHERE folder_id = ${id}`
    )
    await tx.execute(sql`
      DELETE FROM data_entity_map
      WHERE dataset = 'notes.libraries' AND local_id = ${`folder:${id}`}
    `)
    await tx.execute(sql`DELETE FROM library_folders WHERE id = ${id}`)
    await cleanupFolderImage(tx as never, ctx, folder.image_id, record)
    if (ctx?.recorder) {
      for (const entryId of movedEntryIds) {
        await recordLibraryEntryUpsertTx(tx as never, ctx.recorder, entryId, record)
      }
      await recordLibraryEntityTx(tx as never, ctx.recorder, libraryId, record)
    }
    return { ok: true, docIds: [] as number[] }
  })
  if (result.ok) {
    if (record) notifyLocalChange()
    for (const docId of result.docIds) {
      try {
        await cleanupDeletedDocumentIndex(docId)
      } catch {
        // Best-effort retrieval index cleanup after the commit.
      }
    }
  }
  return result.ok
}

export async function moveFolder(
  db: Orm,
  id: number,
  parentId: number | null,
  sortOrder?: number,
  ctx?: LibraryWriteContext
): Promise<boolean> {
  return updateFolder(
    db,
    id,
    {
      parentId,
      ...(sortOrder !== undefined ? { sortOrder } : {})
    },
    ctx
  )
}

/* ─────────────────────────── Entries ─────────────────────────── */

export async function placeEntry(
  db: Orm,
  input: PlacementInput,
  ctx?: LibraryWriteContext
): Promise<number> {
  const recorded = writeRecordFlag(ctx)
  const entryId = await db.transaction(async (tx) =>
    placeEntryTx(
      tx as never,
      {
        libraryId: input.libraryId,
        folderId: input.folderId,
        kind: input.kind === 'todo' ? 'todo' : 'document',
        itemId: input.itemId,
        sortOrder: input.sortOrder
      },
      ctx?.recorder,
      ctx?.record !== false
    )
  )
  if (recorded) notifyLocalChange()
  return entryId
}

export async function moveEntry(
  db: Orm,
  entryId: number,
  input: EntryMoveInput,
  ctx?: LibraryWriteContext
): Promise<boolean> {
  const recorded = writeRecordFlag(ctx)
  const moved = await db.transaction(async (tx) => {
    const entry = rowsOf<{ id: number; library_id: number; folder_id: number | null }>(
      await tx.execute(
        sql`SELECT id, library_id, folder_id FROM library_entries WHERE id = ${entryId} LIMIT 1`
      )
    )[0]
    if (!entry) return false
    await assertLibraryExists(tx, input.libraryId)
    await assertFolderInLibrary(tx, input.folderId, input.libraryId)
    const sortOrder =
      input.sortOrder ??
      (await nextSiblingSortOrder(tx, input.libraryId, input.folderId, entryId))
    await tx.execute(
      sql`UPDATE library_entries
          SET library_id = ${input.libraryId}, folder_id = ${input.folderId}, sort_order = ${sortOrder}, updated_at = now()
          WHERE id = ${entryId}`
    )
    if (ctx?.recorder) {
      await recordLibraryEntryUpsertTx(tx as never, ctx.recorder, entryId, recorded)
    }
    return true
  })
  if (moved && recorded) notifyLocalChange()
  return moved
}

export async function removeEntry(
  db: Orm,
  entryId: number,
  ctx?: LibraryWriteContext
): Promise<boolean> {
  const recorded = writeRecordFlag(ctx)
  const removed = await db.transaction(async (tx) => {
    const existing = rowsOf<{ id: number }>(
      await tx.execute(sql`SELECT id FROM library_entries WHERE id = ${entryId} LIMIT 1`)
    )[0]
    if (!existing) return false
    if (ctx?.recorder) {
      await recordLibraryEntryDeleteTx(tx as never, ctx.recorder, entryId, recorded)
    }
    await tx.execute(sql`DELETE FROM library_entries WHERE id = ${entryId}`)
    return true
  })
  if (removed && recorded) notifyLocalChange()
  return removed
}

export async function reorderEntries(
  db: Orm,
  libraryId: number,
  folderId: number | null,
  orderedEntryIds: number[],
  ctx?: LibraryWriteContext
): Promise<boolean> {
  const recorded = writeRecordFlag(ctx)
  const reordered = await db.transaction(async (tx) => {
    await assertLibraryExists(tx, libraryId)
    await assertFolderInLibrary(tx, folderId, libraryId)
    const folderCondition = folderId === null ? sql`folder_id IS NULL` : sql`folder_id = ${folderId}`
    for (let index = 0; index < orderedEntryIds.length; index += 1) {
      await tx.execute(
        sql`UPDATE library_entries SET sort_order = ${index}, updated_at = now()
            WHERE id = ${orderedEntryIds[index]} AND library_id = ${libraryId} AND ${folderCondition}`
      )
    }
    if (ctx?.recorder) {
      for (const entryId of orderedEntryIds) {
        await recordLibraryEntryUpsertTx(tx as never, ctx.recorder, entryId, recorded)
      }
    }
    return true
  })
  if (reordered && recorded) notifyLocalChange()
  return reordered
}

export async function locateItem(
  db: ExecuteHandle,
  kind: 'doc' | 'todo',
  itemId: number
): Promise<LibraryItemLocation | null> {
  const column = kind === 'doc' ? sql`document_id` : sql`todo_id`
  const row = rowsOf<{ library_id: number; folder_id: number | null; item_id: number }>(
    await db.execute(
      sql`SELECT library_id, folder_id, ${sql.raw(kind === 'doc' ? 'document_id' : 'todo_id')} AS item_id
          FROM library_entries WHERE ${column} = ${itemId} LIMIT 1`
    )
  )[0]
  if (!row) return null
  return {
    library_id: toNumber(row.library_id),
    folder_id: row.folder_id == null ? null : toNumber(row.folder_id),
    kind,
    item_id: toNumber(row.item_id)
  }
}

function buildFolderPath(folders: LibraryTreeFolder[], folderId: number | null): FolderPathNode[] {
  if (folderId == null) return []
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const reversed: FolderPathNode[] = []
  let current: number | null = folderId
  const seen = new Set<number>()
  while (current != null && !seen.has(current)) {
    seen.add(current)
    const folder = byId.get(current)
    if (!folder) break
    reversed.push({ id: folder.id, name: folder.name })
    current = folder.parent_id
  }
  return reversed.reverse()
}

async function listTreeFolders(db: ExecuteHandle, libraryId: number): Promise<LibraryTreeFolder[]> {
  const rows = rowsOf<LibraryTreeFolder>(
    await db.execute(
      sql`SELECT
        f.id, f.library_id, f.parent_id, f.name, f.summary, f.tags,
        COALESCE(f.sort_order, 0) AS sort_order,
        f.created_at::text AS created_at, f.updated_at::text AS updated_at
      FROM library_folders f
      WHERE f.library_id = ${libraryId}
      ORDER BY COALESCE(f.sort_order, 0) ASC, f.id ASC`
    )
  )
  return rows.map((row) => ({
    ...row,
    id: toNumber(row.id),
    library_id: toNumber(row.library_id),
    parent_id: row.parent_id == null ? null : toNumber(row.parent_id),
    sort_order: toNumber(row.sort_order)
  }))
}

async function getLibraryRow(db: ExecuteHandle, libraryId: number): Promise<LibraryRow | null> {
  const row = rowsOf<LibraryRow>(
    await db.execute(
      sql`SELECT
        l.id, l.name, l.summary,
        COALESCE(l.sort_order, 0) AS sort_order,
        l.created_at::text AS created_at, l.updated_at::text AS updated_at,
        (SELECT COUNT(*)::int FROM library_folders f WHERE f.library_id = l.id) AS folder_count,
        (SELECT COUNT(*)::int FROM library_entries e WHERE e.library_id = l.id) AS item_count
      FROM libraries l WHERE l.id = ${libraryId} LIMIT 1`
    )
  )[0]
  if (!row) return null
  return {
    ...row,
    id: toNumber(row.id),
    sort_order: toNumber(row.sort_order),
    folder_count: toNumber(row.folder_count),
    item_count: toNumber(row.item_count)
  }
}

/** Lightweight library tree for AI tools (no cover data URLs or document bodies). */
export async function getLibraryTree(
  db: ExecuteHandle,
  libraryId: number
): Promise<LibraryTree | null> {
  const library = await getLibraryRow(db, libraryId)
  if (!library) return null
  const folders = await listTreeFolders(db, libraryId)
  const entryRows = rowsOf<LibraryTreeEntry>(
    await db.execute(
      sql`SELECT * FROM (
        SELECT
          e.id AS entry_id, e.library_id, e.folder_id,
          'doc' AS kind, d.id AS item_id, d.title, d.summary, d.tags,
          NULL::int AS status, NULL::int AS priority, NULL::text AS due_date,
          d.updated_at::text AS updated_at
        FROM library_entries e
        JOIN documents d ON d.id = e.document_id
        WHERE e.library_id = ${libraryId} AND e.document_id IS NOT NULL
        UNION ALL
        SELECT
          e.id AS entry_id, e.library_id, e.folder_id,
          'todo' AS kind, t.id AS item_id, t.title, t.summary, t.tags,
          COALESCE(t.status, 0) AS status, COALESCE(t.priority, 0) AS priority,
          t.due_date::text AS due_date, t.updated_at::text AS updated_at
        FROM library_entries e
        JOIN todo_items t ON t.id = e.todo_id
        WHERE e.library_id = ${libraryId} AND e.todo_id IS NOT NULL
      ) items
      ORDER BY items.folder_id NULLS FIRST, items.entry_id ASC`
    )
  )
  return {
    library: { id: library.id, name: library.name, summary: library.summary },
    folders,
    entries: entryRows.map((row) => ({
      ...row,
      entry_id: toNumber(row.entry_id),
      library_id: toNumber(row.library_id),
      folder_id: row.folder_id == null ? null : toNumber(row.folder_id),
      item_id: toNumber(row.item_id),
      status: row.status == null ? null : toNumber(row.status),
      priority: row.priority == null ? null : toNumber(row.priority),
      kind: row.kind === 'todo' ? 'todo' : 'doc'
    }))
  }
}

/**
 * Resolve a human-readable folder path (`"Finance / 2026-11"`) within a library.
 * Empty / "/" resolves to the library root. Matching is trimmed and case-insensitive.
 */
export async function resolveFolderPath(
  db: ExecuteHandle,
  libraryId: number,
  folderPath: string
): Promise<FolderPathResolution | null> {
  const library = await getLibraryRow(db, libraryId)
  if (!library) return null
  const folders = await listTreeFolders(db, libraryId)
  const segments = folderPath
    .split(/[/>]/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
  let parentId: number | null = null
  const path: FolderPathNode[] = []
  for (const segment of segments) {
    const match = folders.find(
      (folder) =>
        folder.parent_id === parentId &&
        folder.name.trim().toLowerCase() === segment.toLowerCase()
    )
    if (!match) return null
    parentId = match.id
    path.push({ id: match.id, name: match.name })
  }
  return {
    library_id: libraryId,
    folder_id: parentId,
    folder_path: path.map((node) => node.name).join(' / '),
    path
  }
}

export async function getFolderContext(
  db: ExecuteHandle,
  folderId: number
): Promise<FolderContext | null> {
  const row = rowsOf<LibraryTreeFolder & { library_name: string }>(
    await db.execute(
      sql`SELECT
        f.id, f.library_id, f.parent_id, f.name, f.summary, f.tags,
        COALESCE(f.sort_order, 0) AS sort_order,
        f.created_at::text AS created_at, f.updated_at::text AS updated_at,
        l.name AS library_name
      FROM library_folders f
      JOIN libraries l ON l.id = f.library_id
      WHERE f.id = ${folderId} LIMIT 1`
    )
  )[0]
  if (!row) return null
  const libraryId = toNumber(row.library_id)
  const folders = await listTreeFolders(db, libraryId)
  const path = buildFolderPath(folders, folderId)
  const folder = folders.find((item) => item.id === folderId)
  if (!folder) return null
  return {
    library: { id: libraryId, name: row.library_name },
    folder,
    path,
    folder_path: path.map((node) => node.name).join(' / ')
  }
}

/** Resolve an item's library and folder breadcrumb (used in AI tool results and moves). */
export async function getItemLocation(
  db: ExecuteHandle,
  kind: 'doc' | 'todo',
  itemId: number
): Promise<LibraryLocationInfo | null> {
  const location = await locateItem(db, kind, itemId)
  if (!location) return null
  const library = await getLibraryRow(db, location.library_id)
  if (!library) return null
  const folders = await listTreeFolders(db, location.library_id)
  const path = buildFolderPath(folders, location.folder_id)
  const folderPath = path.map((node) => node.name).join(' / ')
  return {
    item_id: itemId,
    library_id: location.library_id,
    library_name: library.name,
    folder_id: location.folder_id,
    folder_path: folderPath,
    path_label: [library.name, ...path.map((node) => node.name)].join(' / ')
  }
}

/** Batch variant of {@link getItemLocation} for search/list tool output (one entry query + one folder query). */
export async function getItemLocations(
  db: ExecuteHandle,
  kind: 'doc' | 'todo',
  itemIds: number[]
): Promise<LibraryLocationInfo[]> {
  if (itemIds.length === 0) return []
  const column = sql.raw(kind === 'doc' ? 'document_id' : 'todo_id')
  const idList = sql.join(
    itemIds.map((id) => sql`${id}`),
    sql`, `
  )
  const entryRows = rowsOf<{
    item_id: number
    library_id: number
    folder_id: number | null
    library_name: string
  }>(
    await db.execute(
      sql`SELECT le.${column} AS item_id, le.library_id, le.folder_id, l.name AS library_name
          FROM library_entries le
          JOIN libraries l ON l.id = le.library_id
          WHERE le.${column} IN (${idList})`
    )
  )
  if (entryRows.length === 0) return []
  const libraryIds = [...new Set(entryRows.map((row) => toNumber(row.library_id)))]
  const folderRows = rowsOf<LibraryTreeFolder>(
    await db.execute(
      sql`SELECT
        f.id, f.library_id, f.parent_id, f.name, f.summary, f.tags,
        COALESCE(f.sort_order, 0) AS sort_order,
        f.created_at::text AS created_at, f.updated_at::text AS updated_at
      FROM library_folders f
      WHERE f.library_id IN (${sql.join(
        libraryIds.map((id) => sql`${id}`),
        sql`, `
      )})
      ORDER BY COALESCE(f.sort_order, 0) ASC, f.id ASC`
    )
  ).map((row) => ({
    ...row,
    id: toNumber(row.id),
    library_id: toNumber(row.library_id),
    parent_id: row.parent_id == null ? null : toNumber(row.parent_id),
    sort_order: toNumber(row.sort_order)
  }))
  return entryRows.map((row) => {
    const libraryId = toNumber(row.library_id)
    const folderId = row.folder_id == null ? null : toNumber(row.folder_id)
    const folders = folderRows.filter((folder) => folder.library_id === libraryId)
    const path = buildFolderPath(folders, folderId)
    return {
      item_id: toNumber(row.item_id),
      library_id: libraryId,
      library_name: row.library_name,
      folder_id: folderId,
      folder_path: path.map((node) => node.name).join(' / '),
      path_label: [row.library_name, ...path.map((node) => node.name)].join(' / ')
    }
  })
}

/** List all entries whose placement still points at a missing legacy row (migration verification). */
export async function verifyLibraryIntegrity(db: ExecuteHandle): Promise<{
  documentsWithoutEntry: number
  todosWithoutEntry: number
  entriesWithMissingFolder: number
}> {
  const docs = rowsOf<{ n: number }>(
    await db.execute(
      sql`SELECT COUNT(*)::int AS n FROM documents d
          WHERE NOT EXISTS (SELECT 1 FROM library_entries e WHERE e.document_id = d.id)`
    )
  )[0]
  const todos = rowsOf<{ n: number }>(
    await db.execute(
      sql`SELECT COUNT(*)::int AS n FROM todo_items t
          WHERE NOT EXISTS (SELECT 1 FROM library_entries e WHERE e.todo_id = t.id)`
    )
  )[0]
  const folders = rowsOf<{ n: number }>(
    await db.execute(
      sql`SELECT COUNT(*)::int AS n FROM library_entries e
          WHERE e.folder_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM library_folders f WHERE f.id = e.folder_id)`
    )
  )[0]
  return {
    documentsWithoutEntry: toNumber(docs?.n),
    todosWithoutEntry: toNumber(todos?.n),
    entriesWithMissingFolder: toNumber(folders?.n)
  }
}
