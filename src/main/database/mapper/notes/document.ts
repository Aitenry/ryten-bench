import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lte,
  notExists,
  or,
  sql,
  type SQL
} from 'drizzle-orm'
import logger from 'electron-log'
import { changeRecorder, recordingEnabled } from '../../../data-platform/live.ts'
import { withOrm, type Orm } from '../../orm'
import { documents, documents_content, directory_documents, images } from '../../schema'
import { addDocTx, cleanGraphRefs, deleteDocTx, updateDocTx } from './document-transaction'

type DocumentsTableRow = typeof documents.$inferSelect

/** Base document row (fields inferred from the schema) */
export type DocRow = DocumentsTableRow

/**
 * Document list item: metadata + body length (derived from documents_content).
 *
 * The cover image is **not** part of the list payload: it is a full base64 data URL (up to several
 * MB) and the list/search pages only render metadata. Opening a document fetches the cover on
 * demand through {@link DocWithContent} (`getDocById`).
 */
export type DocListItem = Pick<
  DocumentsTableRow,
  'id' | 'title' | 'summary' | 'tags' | 'created_at' | 'updated_at'
> & {
  word_count: number
}

/** One document opened in the editor: the list item plus body and cover image (on-demand load). */
export type DocWithContent = DocListItem & {
  content: string | null
  image: string | null
}

export interface PaginatedResult<T> {
  items: T[]
  hasMore: boolean
  total: number
}

/** Hard upper bound for one list/search page (the notes page loads documents 500 at a time). */
export const MAX_DOC_PAGE_SIZE = 500
const DEFAULT_DOC_LIST_PAGE_SIZE = 10
const DEFAULT_DOC_SEARCH_PAGE_SIZE = 20

/** Clamp a 1-based page number; invalid input falls back to page 1. */
function clampPage(page: number | undefined): number {
  return Number.isFinite(page) ? Math.max(1, Math.floor(page as number)) : 1
}

/** Clamp a page size to 1..MAX_DOC_PAGE_SIZE; invalid input falls back to `fallback`. */
function clampPageSize(pageSize: number | undefined, fallback: number): number {
  const value = Number.isFinite(pageSize) ? Math.floor(pageSize as number) : fallback
  return Math.min(MAX_DOC_PAGE_SIZE, Math.max(1, value))
}

/** Shared projection for list/search pages: metadata + body length, **no cover image data**. */
const docListColumns = {
  id: documents.id,
  title: documents.title,
  summary: documents.summary,
  tags: documents.tags,
  created_at: documents.created_at,
  updated_at: documents.updated_at,
  word_count: sql<number | null>`LENGTH(${documents_content.content})`
}

/** Fall back word_count to 0 (consistent with the original `row.word_count || 0`) and keep the row's other columns */
function normalizeListItem<T extends { word_count: number | null }>(
  row: T
): Omit<T, 'word_count'> & { word_count: number } {
  return { ...row, word_count: row.word_count || 0 }
}

/**
 * "Exclude documents already archived into a knowledge base" condition.
 * The original implementation used `LEFT JOIN directory_documents dd ... WHERE dd.doc_id IS NULL`
 * (when excludeWikiId > 0 it additionally hung wd.wiki_id = $1 on the ON clause, which had no
 * observable effect on the result); the semantics are "the document does not belong to any
 * directory". This version uses NOT EXISTS instead — identical results, and the JOIN no longer
 * has to be spliced into the SQL.
 */
function notInAnyDirectory(db: Orm): SQL {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(directory_documents)
      .where(eq(directory_documents.doc_id, documents.id))
  )
}

async function getDocById(id: number): Promise<DocWithContent | null> {
  return withOrm('getDocById', async (db) => {
    const rows = await db
      .select({ ...docListColumns, content: documents_content.content, image: images.data })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .leftJoin(images, eq(documents_content.image_id, images.id))
      .where(eq(documents.id, id))

    const row = rows[0]
    if (!row) return null
    return normalizeListItem(row)
  })
}

async function getAllDocs(
  page: number = 1,
  pageSize: number = DEFAULT_DOC_LIST_PAGE_SIZE,
  excludeWikiId?: number,
  search?: string
): Promise<PaginatedResult<DocListItem>> {
  return withOrm('getAllDocs', async (db) => {
    const safePage = clampPage(page)
    const safePageSize = clampPageSize(pageSize, DEFAULT_DOC_LIST_PAGE_SIZE)
    const offset = (safePage - 1) * safePageSize
    const hasExclude = excludeWikiId != null && (excludeWikiId === -1 || excludeWikiId > 0)

    const conditions: SQL[] = []
    if (hasExclude) conditions.push(notInAnyDirectory(db))
    if (search) {
      const pattern = `%${search}%`
      conditions.push(
        or(
          ilike(documents.title, pattern),
          ilike(documents.summary, pattern),
          ilike(documents.tags, pattern)
        )!
      )
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined

    const countRows = await db.select({ total: count() }).from(documents).where(where)
    const total = Number(countRows[0]?.total) || 0

    const rows = await db
      .select(docListColumns)
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(where)
      .orderBy(desc(documents.updated_at))
      .limit(safePageSize)
      .offset(offset)

    const items = rows.map(normalizeListItem)
    const hasMore = offset + items.length < total
    return { items, hasMore, total }
  })
}

/** Batch-fetch titles by ID (for displaying graph source documents: only title, no body) */
async function getDocTitlesByIds(ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map()
  return withOrm('getDocTitlesByIds', async (db) => {
    const rows = await db
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(inArray(documents.id, ids))
    return new Map(rows.map((row) => [row.id, row.title]))
  })
}

/**
 * Search documents by keyword (title / summary / tags / body) with an exact total.
 *
 * The page rows and the total come from **one** statement: `count(*) over ()` is computed by the
 * same content scan that produces the page, instead of running a separate `count(*)` over every
 * body first (the previous implementation scanned all bodies twice per query; measured in
 * `tests/manual/qa-2026-12-12/fixes/search/probe-doc-page.mts`).
 * Only an out-of-range page — where the window count has no row to ride on — falls back to one
 * exact count query, so pagination metadata stays correct for pages past the end.
 *
 * Plain `ILIKE '%term%'` cannot use a b-tree index, so the cost still grows with total body bytes;
 * a pg_trgm/FTS index would be needed for that, and PGlite only exposes pg_trgm when the database
 * client is constructed with the extension loaded (see database/store.ts).
 */
async function getDocPage(
  query: string,
  page: number = 1,
  pageSize: number = DEFAULT_DOC_SEARCH_PAGE_SIZE
): Promise<PaginatedResult<DocListItem>> {
  return withOrm('getDocPage', async (db) => {
    const safePage = clampPage(page)
    const safePageSize = clampPageSize(pageSize, DEFAULT_DOC_SEARCH_PAGE_SIZE)
    const offset = (safePage - 1) * safePageSize

    // Use ILIKE-based search across title, summary, tags, and doc content.
    const pattern = `%${query}%`
    const matches = (): SQL =>
      or(
        ilike(documents.title, pattern),
        ilike(documents.summary, pattern),
        ilike(documents.tags, pattern),
        ilike(documents_content.content, pattern)
      )!

    const rawRows = await db
      .select({ ...docListColumns, total_count: sql<number | null>`count(*) over ()` })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(matches())
      .orderBy(desc(documents.updated_at))
      .limit(safePageSize)
      .offset(offset)

    let total = rawRows.length > 0 ? Number(rawRows[0].total_count) || 0 : 0
    if (rawRows.length === 0 && offset > 0) {
      // Requested page is past the last row: no window value available. This is the only path
      // that still runs a second (count-only) statement; normal pages stay single-scan.
      const countRows = await db
        .select({ total: count() })
        .from(documents)
        .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
        .where(matches())
      total = Number(countRows[0]?.total) || 0
    }

    const items = rawRows.map((row) => {
      const item = normalizeListItem(row)
      // Drop the window-count helper column: it is not part of the list DTO.
      delete (item as { total_count?: number | null }).total_count
      return item
    })
    const hasMore = offset + items.length < total
    return { items, hasMore, total }
  })
}

// --- Writes ---
// The transaction bodies (domain rows + transactional-outbox row in one transaction) live in
// `document-transaction.ts`; this module supplies the app ORM, the process-wide change recorder and
// the existing logging/return contracts.

async function addDoc(
  doc: Omit<DocRow, 'id' | 'created_at' | 'updated_at'> & {
    image?: string | null
    content?: string | null
  }
): Promise<number> {
  return withOrm('addDoc', async (db) => {
    const docId = await addDocTx(db, changeRecorder, doc, { record: recordingEnabled })
    logger.info(`Inserted new doc with ID: ${docId}`)
    // Retrieval index: the job is debounced and no-op when no embedding model is configured.
    void import('../../../search/indexer')
      .then(({ scheduleDocumentIndex }) => scheduleDocumentIndex(docId))
      .catch((error) => logger.warn('[embedding-index] Failed to schedule new document:', error))
    return docId
  })
}

async function updateDoc(
  id: number,
  updates: Partial<
    Omit<DocRow, 'id' | 'created_at'> & {
      image?: string | null
      content?: string | null
    }
  >
): Promise<boolean> {
  return withOrm('updateDoc', async (db) => {
    const outcome = await updateDocTx(db, changeRecorder, id, updates, {
      record: recordingEnabled
    })
    if (outcome === 'no-fields') {
      logger.warn('No fields to update for doc with id:', id)
      return false
    }
    if (outcome === 'updated') {
      logger.info(`Updated doc with ID: ${id}`)
      void import('../../../search/indexer')
        .then(({ scheduleDocumentIndex }) => scheduleDocumentIndex(id))
        .catch((error) =>
          logger.warn('[embedding-index] Failed to schedule document update:', error)
        )
      return true
    }
    logger.warn(`No rows updated for doc with ID: ${id}`)
    return false
  })
}

async function deleteDoc(id: number): Promise<boolean> {
  return withOrm('deleteDoc', async (db) => {
    const changes = await deleteDocTx(db, changeRecorder, id, { record: recordingEnabled })
    if (changes > 0) {
      logger.info(`Deleted doc with ID: ${id}, ${changes} row(s) affected.`)
      void import('../../../search/indexer')
        .then(({ removeDocumentFromIndex }) => removeDocumentFromIndex(id))
        .catch((error) =>
          logger.warn('[embedding-index] Failed to remove document from index:', error)
        )
    } else {
      logger.warn(`No rows deleted for doc with ID: ${id}`)
    }
    return true
  })
}

/** Query document IDs created in a time range (so the IPC layer can clean up related node positions before deletion) */
async function getDocIdsByTimeRange(startTime: string, endTime: string): Promise<number[]> {
  return withOrm('getDocIdsByTimeRange', async (db) => {
    const rows = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(gte(documents.created_at, startTime), lte(documents.created_at, endTime)))
    return rows.map((r) => r.id)
  })
}

async function deleteDocsByTimeRange(startTime: string, endTime: string): Promise<number> {
  return withOrm('deleteDocsByTimeRange', async (db) => {
    let deleted = 0
    let deletedIds: number[] = []
    await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(and(gte(documents.created_at, startTime), lte(documents.created_at, endTime)))
      const ids = rows.map((r) => r.id)
      deletedIds = ids
      if (ids.length === 0) return

      await tx.delete(documents_content).where(inArray(documents_content.doc_id, ids))
      const result = await tx
        .delete(documents)
        .where(inArray(documents.id, ids))
        .returning({ id: documents.id })
      deleted = result.length

      // Graph cleanup consistent with the single-delete path (deleteDoc) (fix: previously the two
      // DELETEs committed separately and bypassed graph reference cleanup entirely, leaving
      // dangling references on entities/relations; now it is one transaction with per-doc removal)
      await cleanGraphRefs(tx, ids)
    })
    logger.info(`Deleted ${deleted} docs in time range [${startTime}, ${endTime}]`)
    if (deleted > 0) {
      void import('../../../search/indexer')
        .then(({ removeDocumentFromIndex }) =>
          Promise.all(deletedIds.map((id) => removeDocumentFromIndex(id)))
        )
        .catch((error) =>
          logger.warn('[embedding-index] Failed to remove deleted documents from index:', error)
        )
    }
    return deleted
  })
}

export {
  getDocById,
  getAllDocs,
  getDocTitlesByIds,
  getDocPage,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocIdsByTimeRange,
  deleteDocsByTimeRange
}
