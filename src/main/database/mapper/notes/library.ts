import logger from 'electron-log'
import { changeRecorder, recordingEnabled } from '../../../data-platform/live.ts'
import { withOrm } from '../../orm'
import { addDocTx } from './document-transaction'
import { addTodoItemTx } from './todo-transaction'
import {
  addFolder,
  addLibrary,
  deleteFolder,
  deleteLibrary,
  ensureDefaultLibrary,
  getFolderContext as getFolderContextTx,
  getItemLocation as getItemLocationTx,
  getItemLocations as getItemLocationsTx,
  getLibrarySnapshot,
  getLibraryTree as getLibraryTreeTx,
  listLibraries,
  locateItem,
  moveEntry,
  moveFolder,
  placeEntry,
  removeEntry,
  reorderEntries,
  resolveFolderPath as resolveFolderPathTx,
  updateFolder,
  updateLibrary,
  verifyLibraryIntegrity,
  type EntryMoveInput,
  type EntryPlacement,
  type DeleteFolderOptions,
  type FolderContext,
  type FolderInput,
  type FolderPathResolution,
  type FolderUpdates,
  type LibraryFolderRow,
  type LibraryItemLocation,
  type LibraryItemRow,
  type LibraryLocationInfo,
  type LibraryRow,
  type LibrarySnapshot,
  type LibraryTree,
  type LibraryTreeEntry,
  type LibraryTreeFolder,
  type PlacementInput
} from './library-transaction'

export type {
  EntryMoveInput,
  EntryPlacement,
  DeleteFolderOptions,
  FolderContext,
  FolderInput,
  FolderPathResolution,
  FolderUpdates,
  LibraryFolderRow,
  LibraryItemLocation,
  LibraryItemRow,
  LibraryLocationInfo,
  LibraryRow,
  LibrarySnapshot,
  LibraryTree,
  LibraryTreeEntry,
  LibraryTreeFolder,
  PlacementInput
}

/** Ensure at least one library exists; returns the active/default library id. */
async function ensureLibraryReady(): Promise<number> {
  return withOrm('ensureLibraryReady', async (db) => ensureDefaultLibrary(db))
}

async function listLibrariesMapper(): Promise<LibraryRow[]> {
  return withOrm('listLibraries', async (db) => {
    await ensureDefaultLibrary(db)
    return listLibraries(db)
  })
}

async function getLibrarySnapshotMapper(libraryId: number): Promise<LibrarySnapshot | null> {
  return withOrm('getLibrarySnapshot', async (db) => {
    const id = Number.isInteger(libraryId) && libraryId > 0 ? libraryId : await ensureDefaultLibrary(db)
    const snapshot = await getLibrarySnapshot(db, id)
    if (snapshot) return snapshot
    const fallback = await ensureDefaultLibrary(db)
    return getLibrarySnapshot(db, fallback)
  })
}

async function getLibraryTreeMapper(libraryId: number): Promise<LibraryTree | null> {
  return withOrm('getLibraryTree', async (db) => {
    const id = Number.isInteger(libraryId) && libraryId > 0 ? libraryId : await ensureDefaultLibrary(db)
    return getLibraryTreeTx(db, id)
  })
}

async function resolveFolderPathMapper(
  libraryId: number,
  folderPath: string
): Promise<FolderPathResolution | null> {
  return withOrm('resolveLibraryFolderPath', async (db) => {
    const id = Number.isInteger(libraryId) && libraryId > 0 ? libraryId : await ensureDefaultLibrary(db)
    return resolveFolderPathTx(db, id, folderPath)
  })
}

async function getFolderContextMapper(folderId: number): Promise<FolderContext | null> {
  return withOrm('getLibraryFolderContext', async (db) => getFolderContextTx(db, folderId))
}

async function getItemLocationMapper(
  kind: 'doc' | 'todo',
  itemId: number
): Promise<LibraryLocationInfo | null> {
  return withOrm('getLibraryItemLocation', async (db) => getItemLocationTx(db, kind, itemId))
}

async function getItemLocationsMapper(
  kind: 'doc' | 'todo',
  itemIds: number[]
): Promise<LibraryLocationInfo[]> {
  return withOrm('getLibraryItemLocations', async (db) => getItemLocationsTx(db, kind, itemIds))
}

async function addLibraryMapper(input: { name: string; summary?: string | null }): Promise<number> {
  return withOrm('addLibrary', async (db) => {
    const id = await addLibrary(db, input, {
      recorder: changeRecorder,
      record: recordingEnabled
    })
    logger.info(`Inserted new library with ID: ${id}`)
    return id
  })
}

async function updateLibraryMapper(
  id: number,
  updates: { name?: string; summary?: string | null; sortOrder?: number }
): Promise<boolean> {
  return withOrm('updateLibrary', async (db) =>
    updateLibrary(db, id, updates, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function deleteLibraryMapper(id: number): Promise<boolean> {
  return withOrm('deleteLibrary', async (db) =>
    deleteLibrary(db, id, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function addFolderMapper(input: FolderInput): Promise<number> {
  return withOrm('addLibraryFolder', async (db) =>
    addFolder(db, input, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function updateFolderMapper(id: number, updates: FolderUpdates): Promise<boolean> {
  return withOrm('updateLibraryFolder', async (db) =>
    updateFolder(db, id, updates, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function deleteFolderMapper(id: number, options?: DeleteFolderOptions): Promise<boolean> {
  return withOrm('deleteLibraryFolder', async (db) =>
    deleteFolder(db, id, options, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function moveFolderMapper(
  id: number,
  parentId: number | null,
  sortOrder?: number
): Promise<boolean> {
  return withOrm('moveLibraryFolder', async (db) =>
    moveFolder(db, id, parentId, sortOrder, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function placeEntryMapper(input: PlacementInput): Promise<number> {
  return withOrm('placeLibraryEntry', async (db) =>
    placeEntry(db, input, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function moveEntryMapper(entryId: number, input: EntryMoveInput): Promise<boolean> {
  return withOrm('moveLibraryEntry', async (db) =>
    moveEntry(db, entryId, input, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function removeEntryMapper(entryId: number): Promise<boolean> {
  return withOrm('removeLibraryEntry', async (db) =>
    removeEntry(db, entryId, { recorder: changeRecorder, record: recordingEnabled })
  )
}

async function reorderEntriesMapper(
  libraryId: number,
  folderId: number | null,
  entryIds: number[]
): Promise<boolean> {
  return withOrm('reorderLibraryEntries', async (db) =>
    reorderEntries(db, libraryId, folderId, entryIds, {
      recorder: changeRecorder,
      record: recordingEnabled
    })
  )
}

async function locateItemMapper(
  kind: 'doc' | 'todo',
  itemId: number
): Promise<LibraryItemLocation | null> {
  return withOrm('locateLibraryItem', async (db) => locateItem(db, kind, itemId))
}

async function verifyLibraryIntegrityMapper(): Promise<{
  documentsWithoutEntry: number
  todosWithoutEntry: number
  entriesWithMissingFolder: number
}> {
  return withOrm('verifyLibraryIntegrity', async (db) => verifyLibraryIntegrity(db))
}

async function createLibraryDocumentMapper(input: {
  libraryId: number
  folderId: number | null
  title: string
  summary?: string | null
  tags?: string | null
  content?: string | null
  image?: string | null
}): Promise<number> {
  return withOrm('createLibraryDocument', async (db) => {
    const docId = await addDocTx(
      db,
      changeRecorder,
      {
        title: input.title,
        summary: input.summary ?? null,
        tags: input.tags ?? null,
        content: input.content ?? '',
        image: input.image ?? null
      },
      {
        record: recordingEnabled,
        placement: { libraryId: input.libraryId, folderId: input.folderId }
      }
    )
    void import('../../../search/indexer')
      .then(({ scheduleDocumentIndex }) => scheduleDocumentIndex(docId))
      .catch((error) => logger.warn('[embedding-index] Failed to schedule new document:', error))
    return docId
  })
}

async function createLibraryTodoMapper(input: {
  libraryId: number
  folderId: number | null
  title: string
  content?: string | null
  summary?: string | null
  tags?: string | null
  due_date?: string | null
  priority?: number
  image?: string | null
}): Promise<number> {
  return withOrm('createLibraryTodo', async (db) =>
    addTodoItemTx(
      db,
      changeRecorder,
      {
        title: input.title,
        content: input.content ?? null,
        summary: input.summary ?? null,
        tags: input.tags ?? null,
        image: input.image ?? null,
        due_date: input.due_date ?? null,
        priority: input.priority ?? 0,
        status: 0,
        started_at: null,
        completed_at: null
      },
      {
        record: recordingEnabled,
        placement: { libraryId: input.libraryId, folderId: input.folderId }
      }
    )
  )
}

export {
  ensureLibraryReady,
  listLibrariesMapper as listLibraries,
  getLibrarySnapshotMapper as getLibrarySnapshot,
  getLibraryTreeMapper as getLibraryTree,
  resolveFolderPathMapper as resolveFolderPath,
  getFolderContextMapper as getFolderContext,
  getItemLocationMapper as getItemLocation,
  getItemLocationsMapper as getItemLocations,
  addLibraryMapper as addLibrary,
  updateLibraryMapper as updateLibrary,
  deleteLibraryMapper as deleteLibrary,
  addFolderMapper as addFolder,
  updateFolderMapper as updateFolder,
  deleteFolderMapper as deleteFolder,
  moveFolderMapper as moveFolder,
  placeEntryMapper as placeEntry,
  moveEntryMapper as moveEntry,
  removeEntryMapper as removeEntry,
  reorderEntriesMapper as reorderEntries,
  locateItemMapper as locateItem,
  verifyLibraryIntegrityMapper as verifyLibraryIntegrity,
  createLibraryDocumentMapper as createLibraryDocument,
  createLibraryTodoMapper as createLibraryTodo
}
