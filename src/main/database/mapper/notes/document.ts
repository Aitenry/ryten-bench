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

/** Document list item: document row + body cover + word count (derived from documents_content) */
export type DocListItem = Pick<
  DocumentsTableRow,
  'id' | 'title' | 'summary' | 'tags' | 'created_at' | 'updated_at'
> & {
  image: string | null
  word_count: number
}

export type DocWithContent = DocListItem & {
  content: string | null
}

export interface PaginatedResult<T> {
  items: T[]
  hasMore: boolean
  total: number
}

/** Shared projection for list/search: body cover + word count (LENGTH returns NULL for NULL; callers fall back to 0) */
const docListColumns = {
  id: documents.id,
  title: documents.title,
  summary: documents.summary,
  tags: documents.tags,
  created_at: documents.created_at,
  updated_at: documents.updated_at,
  image: images.data,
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
      .select({ ...docListColumns, content: documents_content.content })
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
  pageSize: number = 10,
  excludeWikiId?: number,
  search?: string
): Promise<PaginatedResult<DocListItem>> {
  return withOrm('getAllDocs', async (db) => {
    const offset = (page - 1) * pageSize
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
      .leftJoin(images, eq(documents_content.image_id, images.id))
      .where(where)
      .orderBy(desc(documents.updated_at))
      .limit(pageSize)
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

async function getDocPage(
  query: string,
  page: number = 1,
  pageSize: number = 20
): Promise<PaginatedResult<DocListItem>> {
  return withOrm('getDocPage', async (db) => {
    const offset = (page - 1) * pageSize

    // Use ILIKE-based search across title, summary, tags, and doc content.
    const pattern = `%${query}%`
    const matches = (): SQL =>
      or(
        ilike(documents.title, pattern),
        ilike(documents.summary, pattern),
        ilike(documents.tags, pattern),
        ilike(documents_content.content, pattern)
      )!

    const countRows = await db
      .select({ total: count() })
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .where(matches())
    const total = Number(countRows[0]?.total) || 0

    if (total === 0) {
      return { items: [], hasMore: false, total: 0 }
    }

    const rows = await db
      .select(docListColumns)
      .from(documents)
      .leftJoin(documents_content, eq(documents.id, documents_content.doc_id))
      .leftJoin(images, eq(documents_content.image_id, images.id))
      .where(matches())
      .orderBy(desc(documents.updated_at))
      .limit(pageSize)
      .offset(offset)

    const items = rows.map(normalizeListItem)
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
