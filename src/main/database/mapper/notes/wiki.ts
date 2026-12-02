import { and, asc, count, countDistinct, desc, eq, getTableColumns } from 'drizzle-orm'
import logger from 'electron-log'
import { changeRecorder, recordingEnabled } from '../../../data-platform/live.ts'
import { withOrm } from '../../orm'
// Migration note: tables from core are accessed through core's aggregated schema entry point.
// Only import this plugin's own tables and the host's shared table (images) here — third-party plugin tables (e.g. a music plugin's playlists)
// must not and may not even exist (they are absent when the plugin is not installed), so cover cleanup is now "keep it if it cannot be deleted" (see deleteWiki).
import { directory_documents, images, wiki, wiki_directories } from '../../schema'
import {
  addDirectoryTx,
  addWikiTx,
  deleteDirectoryTx,
  deleteWikiTx,
  updateDirectoryTx,
  updateWikiTx
} from './wiki-transaction'

type WikiTableRow = typeof wiki.$inferSelect

/** Wiki row (includes cover image data from the images join; doc_count is a derived field) */
export type WikiBaseRow = Pick<
  WikiTableRow,
  'id' | 'title' | 'summary' | 'tags' | 'created_at' | 'updated_at'
> & {
  image: string | null
}

export type WikiRow = WikiBaseRow & {
  doc_count: number
}

/** Wiki directory row (fields inferred from schema) */
export type WikiDirectoryRow = typeof wiki_directories.$inferSelect

export interface PaginatedResult<T> {
  items: T[]
  hasMore: boolean
  total: number
}

/** Projection shared by the wiki list/detail: cover image + distinct document count under the directories */
const wikiListColumns = {
  id: wiki.id,
  title: wiki.title,
  summary: wiki.summary,
  tags: wiki.tags,
  image: images.data,
  created_at: wiki.created_at,
  updated_at: wiki.updated_at,
  doc_count: countDistinct(directory_documents.doc_id)
}

async function getWikiById(id: number): Promise<WikiRow | null> {
  return withOrm('getWikiById', async (db) => {
    const rows = await db
      .select(wikiListColumns)
      .from(wiki)
      .leftJoin(images, eq(wiki.image_id, images.id))
      .leftJoin(wiki_directories, eq(wiki.id, wiki_directories.wiki_id))
      .leftJoin(directory_documents, eq(wiki_directories.id, directory_documents.directory_id))
      .where(eq(wiki.id, id))
      .groupBy(wiki.id, images.data)

    const row = rows[0]
    if (!row) return null
    return { ...row, doc_count: row.doc_count || 0 }
  })
}

async function getAllWikis(
  page: number = 1,
  pageSize: number = 10
): Promise<PaginatedResult<WikiRow>> {
  return withOrm('getAllWikis', async (db) => {
    const offset = (page - 1) * pageSize

    const countRows = await db.select({ total: count() }).from(wiki)
    const total = Number(countRows[0]?.total) || 0

    const rows = await db
      .select(wikiListColumns)
      .from(wiki)
      .leftJoin(images, eq(wiki.image_id, images.id))
      .leftJoin(wiki_directories, eq(wiki.id, wiki_directories.wiki_id))
      .leftJoin(directory_documents, eq(wiki_directories.id, directory_documents.directory_id))
      .groupBy(wiki.id, images.data)
      .orderBy(desc(wiki.updated_at))
      .limit(pageSize)
      .offset(offset)

    const items = rows.map((row) => ({ ...row, doc_count: row.doc_count || 0 }))
    const hasMore = offset + items.length < total
    return { items, hasMore, total }
  })
}

// The write itself (domain rows + transactional-outbox row in one transaction) lives in
// `wiki-transaction.ts`; this module supplies the app ORM, the process-wide change recorder and the
// existing logging.
async function addWiki(
  wikiInput: Omit<WikiBaseRow, 'id' | 'created_at' | 'updated_at'>
): Promise<number> {
  return withOrm('addWiki', async (db) => {
    const id = await addWikiTx(db, changeRecorder, wikiInput, { record: recordingEnabled })
    logger.info(`Inserted new wiki with ID: ${id}`)
    return id
  })
}

async function updateWiki(
  id: number,
  updates: Partial<Omit<WikiBaseRow, 'id' | 'created_at'>>
): Promise<boolean> {
  return withOrm('updateWiki', async (db) => {
    const outcome = await updateWikiTx(db, changeRecorder, id, updates, {
      record: recordingEnabled
    })
    if (outcome === 'no-fields') {
      logger.warn('No fields to update for wiki with id:', id)
      return false
    }
    if (outcome === 'updated') {
      logger.info(`Updated wiki with ID: ${id}`)
      return true
    }
    return false
  })
}

async function deleteWiki(id: number): Promise<boolean> {
  return withOrm('deleteWiki', async (db) => {
    await deleteWikiTx(db, changeRecorder, id, { record: recordingEnabled })
    // The directories are embedded in the wiki entity, so the tombstone covers them too.
    logger.info(`Deleted wiki ${id} and its directory tree (embedded in the wiki entity).`)
    return true
  })
}

async function getDirectoriesByWikiId(wikiId: number): Promise<WikiDirectoryRow[]> {
  return withOrm('getDirectoriesByWikiId', async (db) => {
    return db
      .select()
      .from(wiki_directories)
      .where(eq(wiki_directories.wiki_id, wikiId))
      .orderBy(asc(wiki_directories.sort_order), asc(wiki_directories.id))
  })
}

/** Get a directory by ID (validates that the source/target directory exists and belongs to the same wiki when moving documents) */
async function getDirectoryById(id: number): Promise<WikiDirectoryRow | null> {
  return withOrm('getDirectoryById', async (db) => {
    const rows = await db
      .select()
      .from(wiki_directories)
      .where(eq(wiki_directories.id, id))
      .limit(1)
    return rows[0] ?? null
  })
}

async function addDirectory(
  directory: Omit<WikiDirectoryRow, 'id' | 'created_at' | 'updated_at'>
): Promise<number> {
  return withOrm('addDirectory', async (db) => {
    const id = await addDirectoryTx(db, changeRecorder, directory, { record: recordingEnabled })
    logger.info(`Inserted new directory with ID: ${id}`)
    return id
  })
}

async function updateDirectory(
  id: number,
  updates: Partial<Omit<WikiDirectoryRow, 'id' | 'created_at'>>
): Promise<boolean> {
  return withOrm('updateDirectory', async (db) => {
    const outcome = await updateDirectoryTx(db, changeRecorder, id, updates, {
      record: recordingEnabled
    })
    if (outcome === 'no-fields') {
      logger.warn('No fields to update for directory with id:', id)
      return false
    }
    if (outcome === 'updated') {
      logger.info(`Updated directory with ID: ${id}`)
      return true
    }
    return false
  })
}

async function deleteDirectory(id: number): Promise<boolean> {
  return withOrm('deleteDirectory', async (db) => {
    const deleted = await deleteDirectoryTx(db, changeRecorder, id, { record: recordingEnabled })
    if (deleted) {
      logger.info(`Deleted directory with ID: ${id}.`)
    }
    return deleted
  })
}

async function getDocsByDirectoryId(
  directoryId: number
): Promise<{ doc_id: number; sort_order: number | null }[]> {
  return withOrm('getDocsByDirectoryId', async (db) => {
    return db
      .select({ doc_id: directory_documents.doc_id, sort_order: directory_documents.sort_order })
      .from(directory_documents)
      .where(eq(directory_documents.directory_id, directoryId))
      .orderBy(asc(directory_documents.sort_order), asc(directory_documents.id))
  })
}

async function addDocToDirectory(
  directoryId: number,
  docId: number,
  sortOrder: number = 0
): Promise<number> {
  return withOrm('addDocToDirectory', async (db) => {
    const rows = await db
      .insert(directory_documents)
      .values({ directory_id: directoryId, doc_id: docId, sort_order: sortOrder })
      .returning({ id: directory_documents.id })
    logger.info(`Added doc ${docId} to directory ${directoryId} with ID: ${rows[0].id}`)
    return rows[0].id
  })
}

async function removeDocFromDirectory(directoryId: number, docId: number): Promise<boolean> {
  return withOrm('removeDocFromDirectory', async (db) => {
    const deleted = await db
      .delete(directory_documents)
      .where(
        and(
          eq(directory_documents.directory_id, directoryId),
          eq(directory_documents.doc_id, docId)
        )
      )
      .returning({ id: directory_documents.id })
    if (deleted.length > 0) {
      logger.info(`Removed doc ${docId} from directory ${directoryId}`)
    }
    return deleted.length > 0
  })
}

async function getDirectoriesByDocId(docId: number): Promise<WikiDirectoryRow[]> {
  return withOrm('getDirectoriesByDocId', async (db) => {
    return db
      .select({ ...getTableColumns(wiki_directories) })
      .from(wiki_directories)
      .innerJoin(directory_documents, eq(wiki_directories.id, directory_documents.directory_id))
      .where(eq(directory_documents.doc_id, docId))
      .orderBy(asc(wiki_directories.sort_order), asc(wiki_directories.id))
  })
}

export {
  getWikiById,
  getAllWikis,
  addWiki,
  updateWiki,
  deleteWiki,
  getDirectoriesByWikiId,
  getDirectoryById,
  addDirectory,
  updateDirectory,
  deleteDirectory,
  getDocsByDirectoryId,
  addDocToDirectory,
  removeDocFromDirectory,
  getDirectoriesByDocId
}
