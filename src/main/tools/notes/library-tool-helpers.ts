/**
 * Shared placement/location helpers for the unified-library AI tools.
 *
 * The UI organizes every document and todo as a library entry placed in a folder (or the library
 * root). Tools use the same rules: `libraryId` / `folderId` / `folderPath` resolve to one exact
 * placement, folders are resolved by a `/`-separated breadcrumb path, and moves reuse the same
 * single-parent `placeEntry` write path as drag-and-drop in the renderer.
 */
import { mainFormat } from '../../i18n'
import { getFoldersToolTexts } from '../../i18n/tool-results-folders'
import {
  getFolderContext,
  getItemLocation,
  listLibraries,
  placeEntry,
  resolveFolderPath,
  type LibraryLocationInfo
} from '../../database/mapper/notes/library'

export interface PlacementInputLike {
  libraryId?: number
  folderId?: number
  folderPath?: string
}

export interface ResolvedPlacement {
  libraryId: number
  folderId: number | null
  pathLabel: string
}

export type PlacementResult =
  | { ok: true; placement: ResolvedPlacement }
  | { ok: false; message: string }

export function itemKindLabel(kind: 'doc' | 'todo'): string {
  const tr = getFoldersToolTexts()
  return kind === 'doc' ? tr.folders.kindDoc : tr.folders.kindTodo
}

/** Resolve library/folder parameters to an existing placement (defaults to the library root). */
export async function resolvePlacementInput(input: PlacementInputLike): Promise<PlacementResult> {
  const tr = getFoldersToolTexts()
  const libraries = await listLibraries()

  if (input.folderId !== undefined) {
    const context = await getFolderContext(input.folderId)
    if (!context) {
      return {
        ok: false,
        message: mainFormat(tr.location.folderNotFound, { folderId: input.folderId })
      }
    }
    if (input.libraryId !== undefined && input.libraryId !== context.library.id) {
      return {
        ok: false,
        message: mainFormat(tr.location.folderLibraryMismatch, {
          folderId: input.folderId,
          libraryId: input.libraryId
        })
      }
    }
    return {
      ok: true,
      placement: {
        libraryId: context.library.id,
        folderId: context.folder.id,
        pathLabel: [context.library.name, ...context.path.map((node) => node.name)].join(' / ')
      }
    }
  }

  if (input.libraryId !== undefined) {
    const library = libraries.find((item) => item.id === input.libraryId)
    if (!library) {
      return {
        ok: false,
        message: mainFormat(tr.location.libraryNotFound, { libraryId: input.libraryId })
      }
    }
    const rawPath = input.folderPath?.trim() ?? ''
    if (rawPath !== '') {
      const resolved = await resolveFolderPath(library.id, rawPath)
      if (!resolved) {
        return {
          ok: false,
          message: mainFormat(tr.location.folderPathNotFound, {
            libraryId: library.id,
            path: rawPath
          })
        }
      }
      return {
        ok: true,
        placement: {
          libraryId: library.id,
          folderId: resolved.folder_id,
          pathLabel: [library.name, ...resolved.path.map((node) => node.name)].join(' / ')
        }
      }
    }
    return {
      ok: true,
      placement: { libraryId: library.id, folderId: null, pathLabel: library.name }
    }
  }

  const fallback = libraries[0]
  if (!fallback) {
    return {
      ok: false,
      message: mainFormat(tr.location.libraryNotFound, { libraryId: input.libraryId ?? 0 })
    }
  }
  const rawPath = input.folderPath?.trim() ?? ''
  if (rawPath !== '') {
    const resolved = await resolveFolderPath(fallback.id, rawPath)
    if (!resolved) {
      return {
        ok: false,
        message: mainFormat(tr.location.folderPathNotFound, {
          libraryId: fallback.id,
          path: rawPath
        })
      }
    }
    return {
      ok: true,
      placement: {
        libraryId: fallback.id,
        folderId: resolved.folder_id,
        pathLabel: [fallback.name, ...resolved.path.map((node) => node.name)].join(' / ')
      }
    }
  }
  return {
    ok: true,
    placement: { libraryId: fallback.id, folderId: null, pathLabel: fallback.name }
  }
}

export type MoveResult =
  | { ok: true; from: LibraryLocationInfo; to: LibraryLocationInfo }
  | { ok: false; message: string }

/**
 * Move a document/todo to a new library/folder using the same entry placement write path as the
 * renderer's drag-and-drop and "Move to…" menu action.
 */
export async function moveItemToPlacement(
  kind: 'doc' | 'todo',
  itemId: number,
  input: PlacementInputLike
): Promise<MoveResult> {
  const tr = getFoldersToolTexts()
  const from = await getItemLocation(kind, itemId)
  if (!from) {
    return {
      ok: false,
      message: mainFormat(tr.location.itemNotFound, {
        itemId,
        kind: itemKindLabel(kind)
      })
    }
  }
  const hasTarget =
    input.libraryId !== undefined ||
    input.folderId !== undefined ||
    (input.folderPath !== undefined && input.folderPath.trim() !== '')
  if (!hasTarget) return { ok: false, message: tr.location.targetRequired }

  const normalized: PlacementInputLike = { ...input }
  if (normalized.libraryId === undefined && normalized.folderId === undefined) {
    normalized.libraryId = from.library_id
  }
  const resolved = await resolvePlacementInput(normalized)
  if (!resolved.ok) return resolved
  try {
    await placeEntry({
      libraryId: resolved.placement.libraryId,
      folderId: resolved.placement.folderId,
      kind,
      itemId
    })
  } catch (error) {
    return {
      ok: false,
      message: mainFormat(tr.location.moveFailed, {
        reason: error instanceof Error ? error.message : String(error)
      })
    }
  }
  const to = await getItemLocation(kind, itemId)
  if (!to) {
    return { ok: false, message: tr.location.itemNotFound }
  }
  return { ok: true, from, to }
}

/** One-line location label for tool read/list results, or null when the item is unplaced. */
export async function formatItemLocation(kind: 'doc' | 'todo', itemId: number): Promise<string | null> {
  const location = await getItemLocation(kind, itemId)
  if (!location) return null
  return mainFormat(getFoldersToolTexts().location.label, { path: location.path_label })
}
