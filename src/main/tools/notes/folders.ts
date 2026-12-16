// Unified-library domain handlers (dispatched by the `materials_folders` tool).
//
// Mirrors the renderer's interaction model after the unified-library refactor: libraries own a
// folder tree; folders and the implicit root hold a mixed list of documents and todos; moving an
// item between folders/libraries updates its single placement entry; deleting a folder moves its
// children and items to the parent folder.
import { mainFormat } from '../../i18n'
import { getFoldersToolTexts } from '../../i18n/tool-results-folders'
import { tagsFromColumn } from '../../database/mapper/notes/document-transaction'
import {
  addFolder,
  addLibrary,
  deleteFolder,
  deleteLibrary,
  getFolderContext,
  getItemLocation,
  getLibraryTree,
  listLibraries,
  moveFolder,
  updateFolder,
  updateLibrary,
  type LibraryTree,
  type LibraryTreeEntry,
  type LibraryTreeFolder
} from '../../database/mapper/notes/library'
import {
  moveItemToPlacement,
  resolvePlacementInput,
  type PlacementInputLike
} from './library-tool-helpers'
import { normalizeTagsInput } from './materials-shared'

function pathLabelFrom(libraryName: string, path: Array<{ name: string }>): string {
  return [libraryName, ...path.map((node) => node.name)].join(' / ')
}

function entrySuffix(tr: ReturnType<typeof getFoldersToolTexts>, entry: LibraryTreeEntry): string {
  const parts: string[] = []
  if (entry.kind === 'todo') {
    const statusLabel =
      entry.status === 2
        ? tr.items.statusDone
        : entry.status === 1
          ? tr.items.statusDoing
          : tr.items.statusTodo
    parts.push(mainFormat(tr.items.statusSuffix, { status: statusLabel }))
    if (entry.due_date) parts.push(mainFormat(tr.items.dueSuffix, { due: entry.due_date }))
  }
  const tags = tagsFromColumn(entry.tags)
  if (tags.length > 0) parts.push(mainFormat(tr.items.tagsSuffix, { tags: tags.join(tr.listSeparator) }))
  if (entry.summary) parts.push(mainFormat(tr.items.summarySuffix, { summary: entry.summary }))
  return parts.join('')
}

function entryLine(tr: ReturnType<typeof getFoldersToolTexts>, entry: LibraryTreeEntry, indent = '  '): string {
  const kindLabel = entry.kind === 'doc' ? tr.folders.kindDoc : tr.folders.kindTodo
  return `${indent}[${kindLabel} ${entry.item_id}] ${entry.title}${entrySuffix(tr, entry)}`
}

/** Direct + descendant item counts for every folder (the root key is `null`). */
function countTreeItems(tree: LibraryTree): {
  direct: Map<number | null, number>
  total: Map<number | null, number>
  childFolders: Map<number | null, LibraryTreeFolder[]>
} {
  const direct = new Map<number | null, number>()
  for (const entry of tree.entries) {
    direct.set(entry.folder_id, (direct.get(entry.folder_id) ?? 0) + 1)
  }
  const childFolders = new Map<number | null, LibraryTreeFolder[]>()
  for (const folder of tree.folders) {
    const siblings = childFolders.get(folder.parent_id) ?? []
    siblings.push(folder)
    childFolders.set(folder.parent_id, siblings)
  }
  const total = new Map<number | null, number>()
  const visit = (folderId: number | null): number => {
    if (total.has(folderId)) return total.get(folderId)!
    let count = direct.get(folderId) ?? 0
    for (const child of childFolders.get(folderId) ?? []) count += visit(child.id)
    total.set(folderId, count)
    return count
  }
  visit(null)
  for (const folder of tree.folders) visit(folder.id)
  return { direct, total, childFolders }
}

// ============================================================================
// Libraries
// ============================================================================

export async function listLibrariesHandler(
  params: { page?: number; pageSize?: number } = {}
): Promise<string> {
  const tr = getFoldersToolTexts()
  const libraries = await listLibraries()
  if (libraries.length === 0) return tr.libraries.listEmpty
  const page = Math.max(1, Math.floor(params.page ?? 1))
  const pageSize = Math.min(100, Math.max(1, Math.floor(params.pageSize ?? 20)))
  const pages = Math.max(1, Math.ceil(libraries.length / pageSize))
  const pageItems = libraries.slice((page - 1) * pageSize, page * pageSize)
  if (pageItems.length === 0) {
    return mainFormat(tr.libraries.listPage, { page, pages, total: libraries.length })
  }
  const lines = [mainFormat(tr.libraries.listHeader, { count: libraries.length })]
  if (pages > 1) {
    lines.push(mainFormat(tr.libraries.listPage, { page, pages, total: libraries.length }))
  }
  for (const library of pageItems) {
    lines.push(`  [${library.id}] **${library.name}**`)
    if (library.summary) {
      lines.push(`    ${mainFormat(tr.libraries.summaryLabel, { summary: library.summary })}`)
    }
    lines.push(
      `    ${mainFormat(tr.libraries.countsLabel, {
        folders: library.folder_count,
        items: library.item_count
      })}`
    )
    lines.push('')
  }
  return lines.join('\n')
}

export async function getLibraryHandler(params: { libraryId: number }): Promise<string> {
  const tr = getFoldersToolTexts()
  const libraries = await listLibraries()
  const library = libraries.find((item) => item.id === params.libraryId)
  if (!library) return mainFormat(tr.libraries.notFound, { libraryId: params.libraryId })
  const lines = [mainFormat(tr.libraries.detailHeader, { name: library.name, libraryId: library.id })]
  if (library.summary) {
    lines.push(mainFormat(tr.libraries.summaryLabel, { summary: library.summary }))
  }
  lines.push(
    mainFormat(tr.libraries.countsLabel, {
      folders: library.folder_count,
      items: library.item_count
    })
  )
  if (library.created_at) lines.push(mainFormat(tr.libraries.createdAt, { createdAt: library.created_at }))
  if (library.updated_at) lines.push(mainFormat(tr.libraries.updatedAt, { updatedAt: library.updated_at }))
  return lines.join('\n')
}

export async function createLibraryHandler(params: {
  name: string
  summary?: string
}): Promise<string> {
  const tr = getFoldersToolTexts()
  if (!params.name?.trim()) return tr.libraries.nameRequired
  const id = await addLibrary({
    name: params.name.trim(),
    summary: params.summary?.trim() || null
  })
  return mainFormat(tr.libraries.created, { id, name: params.name.trim() })
}

export async function updateLibraryHandler(params: {
  libraryId: number
  name?: string
  summary?: string | null
}): Promise<string> {
  const tr = getFoldersToolTexts()
  const libraries = await listLibraries()
  const current = libraries.find((item) => item.id === params.libraryId)
  if (!current) return mainFormat(tr.libraries.notFound, { libraryId: params.libraryId })
  if (params.name !== undefined && !params.name.trim()) return tr.libraries.nameRequired
  const updates: { name?: string; summary?: string | null } = {}
  if (params.name !== undefined) updates.name = params.name.trim()
  if (params.summary !== undefined) updates.summary = params.summary?.trim() || null
  if (Object.keys(updates).length === 0) return tr.libraries.noFieldsToUpdate
  await updateLibrary(params.libraryId, updates)
  return mainFormat(tr.libraries.updated, {
    libraryId: params.libraryId,
    name: updates.name ?? current.name
  })
}

export async function deleteLibraryHandler(params: { libraryId: number }): Promise<string> {
  const tr = getFoldersToolTexts()
  const libraries = await listLibraries()
  const current = libraries.find((item) => item.id === params.libraryId)
  if (!current) return mainFormat(tr.libraries.notFound, { libraryId: params.libraryId })
  if (libraries.length <= 1) return tr.libraries.lastLibrary
  const ok = await deleteLibrary(params.libraryId)
  if (!ok) return tr.libraries.lastLibrary
  return mainFormat(tr.libraries.deleted, {
    libraryId: current.id,
    name: current.name,
    folders: current.folder_count,
    items: current.item_count
  })
}

// ============================================================================
// Folders
// ============================================================================

export async function getFolderTreeHandler(params: { libraryId: number }): Promise<string> {
  const tr = getFoldersToolTexts()
  const tree = await getLibraryTree(params.libraryId)
  if (!tree) return mainFormat(tr.libraries.notFound, { libraryId: params.libraryId })
  const { total, childFolders } = countTreeItems(tree)
  const lines: string[] = []
  if (tree.folders.length === 0) {
    lines.push(mainFormat(tr.folders.treeHeader, { name: tree.library.name, count: 0 }))
    lines.push(mainFormat(tr.folders.treeEmpty, { name: tree.library.name }))
  } else {
    lines.push(
      mainFormat(tr.folders.treeHeader, {
        name: tree.library.name,
        count: tree.folders.length
      })
    )
    const renderFolder = (folder: LibraryTreeFolder, depth: number, isLast: boolean): void => {
      const indent = '  '.repeat(depth)
      const branch = isLast ? '└─ ' : '├─ '
      lines.push(
        mainFormat(tr.folders.folderLine, {
          indent,
          branch,
          folderId: folder.id,
          name: folder.name,
          items: total.get(folder.id) ?? 0
        })
      )
      const children = childFolders.get(folder.id) ?? []
      children.forEach((child, index) =>
        renderFolder(child, depth + 1, index === children.length - 1)
      )
    }
    const roots = childFolders.get(null) ?? []
    roots.forEach((folder, index) => renderFolder(folder, 0, index === roots.length - 1))
  }
  const rootEntries = tree.entries.filter((entry) => entry.folder_id === null)
  if (rootEntries.length > 0) {
    lines.push('', tr.folders.rootItemsHeader)
    for (const entry of rootEntries) lines.push(entryLine(tr, entry, '  '))
  }
  return lines.join('\n')
}

export async function getFolderHandler(params: { folderId: number }): Promise<string> {
  const tr = getFoldersToolTexts()
  const context = await getFolderContext(params.folderId)
  if (!context) return mainFormat(tr.folders.folderNotFound, { folderId: params.folderId })
  const tree = await getLibraryTree(context.library.id)
  if (!tree) return mainFormat(tr.libraries.notFound, { libraryId: context.library.id })
  const { direct } = countTreeItems(tree)
  const pathLabel = pathLabelFrom(context.library.name, context.path)
  const lines = [
    mainFormat(tr.folders.folderHeader, { path: pathLabel, folderId: context.folder.id }),
    mainFormat(tr.folders.folderMeta, {
      library: context.library.name,
      folders: (tree.folders.filter((folder) => folder.parent_id === context.folder.id)).length,
      items: direct.get(context.folder.id) ?? 0
    })
  ]
  const childFolders = tree.folders.filter((folder) => folder.parent_id === context.folder.id)
  lines.push('', tr.folders.childrenHeader)
  if (childFolders.length === 0) lines.push(`  ${tr.folders.childrenEmpty}`)
  for (const child of childFolders) {
    const count = tree.entries.filter((entry) => entry.folder_id === child.id).length
    lines.push(mainFormat(tr.items.folderLine, { folderId: child.id, name: child.name, items: count }))
  }
  const entries = tree.entries.filter((entry) => entry.folder_id === context.folder.id)
  lines.push('', tr.folders.itemsHeader)
  if (entries.length === 0) lines.push(`  ${tr.folders.itemsEmpty}`)
  for (const entry of entries) lines.push(entryLine(tr, entry, '  '))
  return lines.join('\n')
}

export async function createFolderHandler(params: {
  libraryId?: number
  parentId?: number | null
  folderPath?: string
  name: string
  summary?: string
  tags?: string | string[] | null
}): Promise<string> {
  const tr = getFoldersToolTexts()
  if (!params.name?.trim()) return tr.folders.nameRequired
  let libraryId: number
  let parentId: number | null = null
  if (params.parentId !== undefined && params.parentId !== null) {
    const parent = await getFolderContext(params.parentId)
    if (!parent) {
      return mainFormat(tr.folders.parentNotFound, { parentId: params.parentId })
    }
    if (params.libraryId !== undefined && params.libraryId !== parent.library.id) {
      return mainFormat(tr.location.folderLibraryMismatch, {
        folderId: params.parentId,
        libraryId: params.libraryId
      })
    }
    libraryId = parent.library.id
    parentId = parent.folder.id
  } else {
    const resolved = await resolvePlacementInput({
      libraryId: params.libraryId,
      folderPath: params.folderPath
    })
    if (!resolved.ok) return resolved.message
    libraryId = resolved.placement.libraryId
    parentId = resolved.placement.folderId
  }

  const id = await addFolder({
    libraryId,
    parentId,
    name: params.name.trim(),
    summary: params.summary?.trim() || null,
    tags: normalizeTagsInput(params.tags) ?? null
  })
  const created = await getFolderContext(id)
  const pathLabel = created
    ? pathLabelFrom(created.library.name, created.path)
    : params.name.trim()
  return mainFormat(tr.folders.created, { id, path: pathLabel })
}

export async function updateFolderHandler(params: {
  folderId: number
  name?: string
  summary?: string | null
  tags?: string | string[] | null
}): Promise<string> {
  const tr = getFoldersToolTexts()
  const context = await getFolderContext(params.folderId)
  if (!context) return mainFormat(tr.folders.folderNotFound, { folderId: params.folderId })
  if (params.name !== undefined && !params.name.trim()) return tr.folders.nameRequired
  const updates: { name?: string; summary?: string | null; tags?: string | null } = {}
  if (params.name !== undefined) updates.name = params.name.trim()
  if (params.summary !== undefined) updates.summary = params.summary?.trim() || null
  if (params.tags !== undefined) {
    updates.tags = normalizeTagsInput(params.tags) ?? null
  }
  if (Object.keys(updates).length === 0) return tr.folders.noFieldsToUpdate
  await updateFolder(params.folderId, updates)
  const updated = await getFolderContext(params.folderId)
  const pathLabel = updated
    ? pathLabelFrom(updated.library.name, updated.path)
    : context.folder.name
  return mainFormat(tr.folders.updated, { folderId: params.folderId, path: pathLabel })
}

export async function moveFolderHandler(params: {
  folderId: number
  parentId: number | null
}): Promise<string> {
  const tr = getFoldersToolTexts()
  const context = await getFolderContext(params.folderId)
  if (!context) return mainFormat(tr.folders.folderNotFound, { folderId: params.folderId })
  if (params.parentId !== null) {
    const parent = await getFolderContext(params.parentId)
    if (!parent || parent.library.id !== context.library.id) {
      return mainFormat(tr.folders.parentNotFound, { parentId: params.parentId })
    }
  }
  try {
    await moveFolder(params.folderId, params.parentId)
  } catch (error) {
    return mainFormat(tr.folders.moveFailed, {
      reason: error instanceof Error ? error.message : String(error)
    })
  }
  const moved = await getFolderContext(params.folderId)
  const pathLabel = moved ? pathLabelFrom(moved.library.name, moved.path) : context.folder.name
  return mainFormat(tr.folders.moved, { folderId: params.folderId, path: pathLabel })
}

export async function deleteFolderHandler(params: {
  folderId: number
  deleteContents?: boolean
}): Promise<string> {
  const tr = getFoldersToolTexts()
  const context = await getFolderContext(params.folderId)
  if (!context) return mainFormat(tr.folders.folderNotFound, { folderId: params.folderId })
  const deleteContents = params.deleteContents === true
  const ok = await deleteFolder(params.folderId, { deleteContents })
  if (!ok) return mainFormat(tr.folders.folderNotFound, { folderId: params.folderId })
  return mainFormat(deleteContents ? tr.folders.deletedWithContents : tr.folders.deleted, {
    folderId: context.folder.id,
    name: context.folder.name
  })
}

// ============================================================================
// Items (mixed documents + todos in a folder/root)
// ============================================================================

export async function listFolderItemsHandler(params: PlacementInputLike): Promise<string> {
  const tr = getFoldersToolTexts()
  const resolved = await resolvePlacementInput(params)
  if (!resolved.ok) return resolved.message
  const target = resolved.placement
  const tree = await getLibraryTree(target.libraryId)
  if (!tree) return mainFormat(tr.libraries.notFound, { libraryId: target.libraryId })
  const { total, childFolders } = countTreeItems(tree)
  const folders = childFolders.get(target.folderId) ?? []
  const entries = tree.entries.filter((entry) => entry.folder_id === target.folderId)
  const lines = [
    mainFormat(tr.items.listHeader, {
      path: target.pathLabel,
      folders: folders.length,
      items: entries.length
    })
  ]
  if (folders.length === 0 && entries.length === 0) return lines[0].trimEnd() + '\n\n' + tr.items.empty
  for (const folder of folders) {
    lines.push(
      mainFormat(tr.items.folderLine, {
        folderId: folder.id,
        name: folder.name,
        items: total.get(folder.id) ?? 0
      })
    )
  }
  for (const entry of entries) lines.push(entryLine(tr, entry, '  '))
  return lines.join('\n')
}

export async function moveItemHandler(params: {
  kind: 'doc' | 'todo'
  itemId: number
  libraryId?: number
  folderId?: number
  folderPath?: string
}): Promise<string> {
  const tr = getFoldersToolTexts()
  const result = await moveItemToPlacement(params.kind, params.itemId, {
    libraryId: params.libraryId,
    folderId: params.folderId,
    folderPath: params.folderPath
  })
  if (!result.ok) return result.message
  const kindLabel = params.kind === 'doc' ? tr.folders.kindDoc : tr.folders.kindTodo
  return mainFormat(tr.items.moved, {
    kind: kindLabel,
    itemId: params.itemId,
    from: result.from.path_label,
    to: result.to.path_label
  })
}

export async function locateItemHandler(params: {
  kind: 'doc' | 'todo'
  itemId: number
}): Promise<string> {
  const tr = getFoldersToolTexts()
  const location = await getItemLocation(params.kind, params.itemId)
  const kindLabel = params.kind === 'doc' ? tr.folders.kindDoc : tr.folders.kindTodo
  if (!location) {
    return mainFormat(tr.items.notPlaced, { kind: kindLabel, itemId: params.itemId })
  }
  return mainFormat(tr.items.located, {
    kind: kindLabel,
    itemId: params.itemId,
    path: location.path_label
  })
}
