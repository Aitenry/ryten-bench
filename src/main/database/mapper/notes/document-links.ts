/**
 * Mapper for the `notes.document-links` set (`directory_documents`).
 *
 * The write paths delegate to `document-links-transaction.ts`, which commits the domain row and the
 * optional outbox change in one transaction; this module supplies the app ORM, the process-wide
 * recorder and the edition-gated `recordingEnabled`. The read helpers keep the historical query
 * shapes (sorted by `(sort_order, id)`), so callers see no API change after the move from
 * `mapper/notes/wiki.ts`, which re-exports these functions for compatibility.
 *
 * A "move" is not a primitive: the tools layer removes the document from the old directory and adds
 * it to the new one, which records a tombstone for the old membership and an upsert for the new one.
 */
import { asc, eq, getTableColumns } from 'drizzle-orm'
import logger from 'electron-log'
import { changeRecorder, recordingEnabled } from '../../../data-platform/live.ts'
import { withOrm } from '../../orm'
import { directory_documents, wiki_directories } from '../../schema'
import { addDocToDirectoryTx, removeDocFromDirectoryTx } from './document-links-transaction'
import type { WikiDirectoryRow } from './wiki'

/** Documents attached to one directory, in display order. */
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

/**
 * Attaches a document to a directory (`sort_order` defaults to 0) and records the link change.
 * Returns the local `directory_documents.id`; a repeated call repositions the same membership.
 */
async function addDocToDirectory(
  directoryId: number,
  docId: number,
  sortOrder: number = 0
): Promise<number> {
  return withOrm('addDocToDirectory', async (db) => {
    const id = await addDocToDirectoryTx(db, changeRecorder, directoryId, docId, sortOrder, {
      record: recordingEnabled
    })
    logger.info(`Added doc ${docId} to directory ${directoryId} with ID: ${id}`)
    return id
  })
}

/** Detaches a document from a directory and records the link tombstone. */
async function removeDocFromDirectory(directoryId: number, docId: number): Promise<boolean> {
  return withOrm('removeDocFromDirectory', async (db) => {
    const removed = await removeDocFromDirectoryTx(db, changeRecorder, directoryId, docId, {
      record: recordingEnabled
    })
    if (removed) {
      logger.info(`Removed doc ${docId} from directory ${directoryId}`)
    }
    return removed
  })
}

/** Directories that contain one document, in display order. */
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

export { getDocsByDirectoryId, addDocToDirectory, removeDocFromDirectory, getDirectoriesByDocId }
