import logger from 'electron-log'
import type { IpcHandlerMap } from '../register'
import {
  addFolder,
  addLibrary,
  createLibraryDocument,
  createLibraryTodo,
  deleteFolder,
  deleteLibrary,
  getLibrarySnapshot,
  listLibraries,
  locateItem,
  moveEntry,
  moveFolder,
  placeEntry,
  removeEntry,
  reorderEntries,
  updateFolder,
  updateLibrary,
  type EntryMoveInput,
  type FolderInput,
  type FolderUpdates,
  type PlacementInput
} from '../../database/mapper/notes/library'
import { shrinkLibrarySnapshot } from './library-thumbnail'

/**
 * Unified multi-library IPC handlers (`notes:library-*`).
 *
 * Content CRUD (update/delete/status/body) stays on the existing `notes:doc-*` / `notes:todo-*`
 * channels; these handlers own libraries, folders, placements and the mixed snapshot used by the
 * library tree and root/folder pages.
 */
export const libraryIpcHandlers: IpcHandlerMap = {
  'notes:library-list': async () => {
    try {
      return await listLibraries()
    } catch (error) {
      logger.error('Error in notes:library-list:', error)
      throw error
    }
  },

  'notes:library-add': async (input: { name: string; summary?: string | null }) => {
    try {
      return await addLibrary(input)
    } catch (error) {
      logger.error('Error in notes:library-add:', error)
      throw error
    }
  },

  'notes:library-update': async (
    id: number,
    updates: { name?: string; summary?: string | null; sortOrder?: number }
  ) => {
    try {
      return await updateLibrary(id, updates)
    } catch (error) {
      logger.error('Error in notes:library-update:', error)
      throw error
    }
  },

  'notes:library-delete': async (id: number) => {
    try {
      return await deleteLibrary(id)
    } catch (error) {
      logger.error('Error in notes:library-delete:', error)
      throw error
    }
  },

  'notes:library-snapshot': async (libraryId: number) => {
    try {
      const snapshot = await getLibrarySnapshot(libraryId)
      return snapshot ? shrinkLibrarySnapshot(snapshot) : null
    } catch (error) {
      logger.error('Error in notes:library-snapshot:', error)
      throw error
    }
  },

  'notes:library-locate-item': async (kind: 'doc' | 'todo', itemId: number) => {
    try {
      return await locateItem(kind, itemId)
    } catch (error) {
      logger.error('Error in notes:library-locate-item:', error)
      throw error
    }
  },

  'notes:library-folder-add': async (input: FolderInput) => {
    try {
      return await addFolder(input)
    } catch (error) {
      logger.error('Error in notes:library-folder-add:', error)
      throw error
    }
  },

  'notes:library-folder-update': async (id: number, updates: FolderUpdates) => {
    try {
      return await updateFolder(id, updates)
    } catch (error) {
      logger.error('Error in notes:library-folder-update:', error)
      throw error
    }
  },

  'notes:library-folder-delete': async (id: number, options?: { deleteContents?: boolean }) => {
    try {
      return await deleteFolder(id, options)
    } catch (error) {
      logger.error('Error in notes:library-folder-delete:', error)
      throw error
    }
  },

  'notes:library-folder-move': async (id: number, parentId: number | null, sortOrder?: number) => {
    try {
      return await moveFolder(id, parentId, sortOrder)
    } catch (error) {
      logger.error('Error in notes:library-folder-move:', error)
      throw error
    }
  },

  'notes:library-entry-place': async (input: PlacementInput) => {
    try {
      return await placeEntry(input)
    } catch (error) {
      logger.error('Error in notes:library-entry-place:', error)
      throw error
    }
  },

  'notes:library-entry-move': async (entryId: number, input: EntryMoveInput) => {
    try {
      return await moveEntry(entryId, input)
    } catch (error) {
      logger.error('Error in notes:library-entry-move:', error)
      throw error
    }
  },

  'notes:library-entry-remove': async (entryId: number) => {
    try {
      return await removeEntry(entryId)
    } catch (error) {
      logger.error('Error in notes:library-entry-remove:', error)
      throw error
    }
  },

  'notes:library-entry-reorder': async (
    libraryId: number,
    folderId: number | null,
    entryIds: number[]
  ) => {
    try {
      return await reorderEntries(libraryId, folderId, entryIds)
    } catch (error) {
      logger.error('Error in notes:library-entry-reorder:', error)
      throw error
    }
  },

  'notes:library-create-doc': async (input: {
    libraryId: number
    folderId: number | null
    title: string
    summary?: string | null
    tags?: string | null
    content?: string | null
  }) => {
    try {
      return await createLibraryDocument(input)
    } catch (error) {
      logger.error('Error in notes:library-create-doc:', error)
      throw error
    }
  },

  'notes:library-create-todo': async (input: {
    libraryId: number
    folderId: number | null
    title: string
    content?: string | null
    summary?: string | null
    tags?: string | null
    due_date?: string | null
    priority?: number
    image?: string | null
  }) => {
    try {
      return await createLibraryTodo(input)
    } catch (error) {
      logger.error('Error in notes:library-create-todo:', error)
      throw error
    }
  }
}

export default libraryIpcHandlers
