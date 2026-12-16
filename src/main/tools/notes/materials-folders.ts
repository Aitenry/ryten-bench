/**
 * `materials_folders` — unified-library domain of the materials-organization tools.
 *
 * Unified-library folder tool:
 * libraries own folder trees; folders and the library root hold a mixed list of documents and
 * todos; item placement is a single-parent library entry shared with the renderer tree/folder
 * pages. Document bodies stay with `materials_docs_*`; todo bodies stay with `materials_todos_*`.
 */
import * as z from 'zod/v4'
import { tool } from '../../ai/tools'
import type { StructuredToolInterface } from '../../ai/tools'
import {
  createFolderHandler,
  createLibraryHandler,
  deleteFolderHandler,
  deleteLibraryHandler,
  getFolderHandler,
  getFolderTreeHandler,
  getLibraryHandler,
  listFolderItemsHandler,
  listLibrariesHandler,
  locateItemHandler,
  moveFolderHandler,
  moveItemHandler,
  updateFolderHandler,
  updateLibraryHandler
} from './folders'
import { missingParamText, tagsInputSchema } from './materials-shared'

export const MATERIALS_FOLDERS_TOOL = 'materials_folders'

const COMMANDS = [
  'library.list',
  'library.get',
  'library.create',
  'library.update',
  'library.delete',
  'folder.tree',
  'folder.get',
  'folder.create',
  'folder.update',
  'folder.move',
  'folder.delete',
  'item.list',
  'item.move',
  'item.locate'
] as const

const DESCRIPTION = `Materials · libraries and folders — browse the unified library tree and move documents/todos between folders.

The library is the only container: each library owns one folder tree (folders can nest to any depth), and every
document or todo has exactly one placement in a folder or at the library root. Folder counts include items in
subfolders. Folder paths use "/" between names (e.g. "Finance/2026-11"); empty or "/" means the library root.

  library.list    list libraries with folder/item counts: page?, pageSize?
  library.get     library detail + counts: libraryId
  library.create  create a library: name, summary?
  library.update  update a library: libraryId, name?, summary?
  library.delete  delete a library and all its content (irreversible; the last library cannot be deleted): libraryId
  folder.tree     folder tree with descendant item counts + root items: libraryId
  folder.get      folder detail, breadcrumb, direct subfolders and items: folderId
  folder.create   create a folder: libraryId?, parentId? or folderPath?, name, summary?, tags?
  folder.update   rename / update metadata: folderId, name?, summary?, tags?
  folder.move     move a folder: folderId, parentId (null moves it to the library root)
  folder.delete   delete a folder: folderId, deleteContents? (false moves its subfolders/items to the parent folder;
                  true permanently deletes the whole folder subtree with all documents and todos inside it)
  item.list       list direct mixed children of a folder or root: libraryId?, folderId?, folderPath?
  item.move       move a document/todo to another folder or library: kind (doc|todo), itemId, target libraryId?, folderId? or folderPath?
  item.locate     show where a document/todo lives: kind (doc|todo), itemId

Use materials_docs_write / materials_todos_write to create or edit document/todo content and metadata; pass
libraryId/folderId/folderPath there to create directly inside a folder. Tags accept a string array or a JSON array string.`

const schema = z.object({
  command: z.enum(COMMANDS).describe('Operation to run; see the tool description'),
  libraryId: z.number().int().positive().optional().describe('Library ID'),
  folderId: z.number().int().positive().optional().describe('Folder ID'),
  parentId: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe('[folder.create/folder.move] Parent folder ID; null = library root'),
  folderPath: z
    .string()
    .optional()
    .describe('Folder breadcrumb path using "/" (e.g. "Finance/2026-11"); empty or "/" = library root'),
  kind: z.enum(['doc', 'todo']).optional().describe('[item.move/item.locate] Item kind'),
  itemId: z.number().int().positive().optional().describe('[item.move/item.locate] Document or todo ID'),
  deleteContents: z
    .boolean()
    .optional()
    .describe('[folder.delete] True deletes all subfolders, documents and todos under the folder; default moves them to the parent folder'),
  name: z.string().optional().describe('[library.create/update, folder.create/update] Name'),
  summary: z.string().nullable().optional().describe('Description / summary'),
  tags: tagsInputSchema.nullable().optional().describe('Tags as a string array or JSON array string'),
  page: z.number().int().min(1).optional().describe('[library.list] Page number (default 1)'),
  pageSize: z.number().int().min(1).max(100).optional().describe('[library.list] Page size')
})

type FoldersParams = z.infer<typeof schema>

async function dispatch(params: FoldersParams): Promise<string> {
  const p = params as Record<string, unknown>
  switch (params.command) {
    case 'library.list':
      return listLibrariesHandler({ page: params.page, pageSize: params.pageSize })
    case 'library.get':
      return missingParamText(p, ['libraryId']) || getLibraryHandler({ libraryId: params.libraryId! })
    case 'library.create':
      return (
        missingParamText(p, ['name']) ||
        createLibraryHandler({ name: params.name!, summary: params.summary ?? undefined })
      )
    case 'library.update':
      return (
        missingParamText(p, ['libraryId']) ||
        updateLibraryHandler({
          libraryId: params.libraryId!,
          name: params.name,
          summary: params.summary
        })
      )
    case 'library.delete':
      return (
        missingParamText(p, ['libraryId']) ||
        deleteLibraryHandler({ libraryId: params.libraryId! })
      )
    case 'folder.tree':
      return (
        missingParamText(p, ['libraryId']) ||
        getFolderTreeHandler({ libraryId: params.libraryId! })
      )
    case 'folder.get':
      return (
        missingParamText(p, ['folderId']) || getFolderHandler({ folderId: params.folderId! })
      )
    case 'folder.create':
      return (
        missingParamText(p, ['name']) ||
        createFolderHandler({
          libraryId: params.libraryId,
          parentId: params.parentId,
          folderPath: params.folderPath,
          name: params.name!,
          summary: params.summary ?? undefined,
          tags: params.tags
        })
      )
    case 'folder.update':
      return (
        missingParamText(p, ['folderId']) ||
        updateFolderHandler({
          folderId: params.folderId!,
          name: params.name,
          summary: params.summary,
          tags: params.tags
        })
      )
    case 'folder.move': {
      const missing = missingParamText(p, ['folderId'])
      if (missing) return missing
      if (params.parentId === undefined) {
        return missingParamText(p, ['parentId']) ?? ''
      }
      return moveFolderHandler({ folderId: params.folderId!, parentId: params.parentId })
    }
    case 'folder.delete':
      return (
        missingParamText(p, ['folderId']) ||
        deleteFolderHandler({
          folderId: params.folderId!,
          deleteContents: params.deleteContents
        })
      )
    case 'item.list':
      return listFolderItemsHandler({
        libraryId: params.libraryId,
        folderId: params.folderId,
        folderPath: params.folderPath
      })
    case 'item.move':
      return (
        missingParamText(p, ['kind', 'itemId']) ||
        moveItemHandler({
          kind: params.kind!,
          itemId: params.itemId!,
          libraryId: params.libraryId,
          folderId: params.folderId,
          folderPath: params.folderPath
        })
      )
    case 'item.locate':
      return (
        missingParamText(p, ['kind', 'itemId']) ||
        locateItemHandler({ kind: params.kind!, itemId: params.itemId! })
      )
    default:
      return `Unknown command: ${String(params.command)}`
  }
}

export function buildMaterialsFoldersTool(): StructuredToolInterface {
  return tool(dispatch, {
    name: MATERIALS_FOLDERS_TOOL,
    description: DESCRIPTION,
    schema
  })
}
