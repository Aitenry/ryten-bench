import dayjs from 'dayjs'
import type {
  LibraryFolderRow,
  LibraryItemRow,
  LibraryRow,
  LibrarySnapshot
} from '../../../../../shared/notes/types'

/** Library presentation preferences shared by the root and folder pages. */
export type LibraryViewMode = 'grid' | 'list'
export type LibrarySortKey = 'manual' | 'modified' | 'created' | 'title'

export interface LibraryPrefs {
  viewMode: LibraryViewMode
  sortBy: LibrarySortKey
  foldersFirst: boolean
}

export interface LibrarySortable {
  title: string
  updatedAt?: string | null
  createdAt?: string | null
  isFolder: boolean
}

export interface LibraryFolderPreview {
  cover?: string | null
  title?: string
  text?: string
  tags?: string[]
}

export const LIBRARY_PREFS_STORAGE_KEY = 'rytenbench.notes.library.prefs.v1'
export const LIBRARY_ACTIVE_STORAGE_KEY = 'rytenbench.notes.library.active.v1'

export const DEFAULT_LIBRARY_PREFS: LibraryPrefs = {
  viewMode: 'grid',
  sortBy: 'manual',
  foldersFirst: true
}

function timeValue(value?: string | null): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function compareTitles(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

/** Sort a mixed list of folders and items using the current Quiet-style view menu prefs. */
export function sortLibraryEntries<T extends LibrarySortable>(
  entries: T[],
  prefs: Pick<LibraryPrefs, 'sortBy' | 'foldersFirst'>
): T[] {
  const sorted = [...entries]
  sorted.sort((a, b) => {
    if (prefs.foldersFirst && a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1
    switch (prefs.sortBy) {
      case 'title':
        return compareTitles(a.title, b.title)
      case 'modified':
        return timeValue(b.updatedAt) - timeValue(a.updatedAt) || compareTitles(a.title, b.title)
      case 'created':
        return timeValue(b.createdAt) - timeValue(a.createdAt) || compareTitles(a.title, b.title)
      case 'manual':
      default:
        return 0
    }
  })
  return sorted
}

/** Compact timestamp used on cards and in the list view (Quiet uses `MM-DD HH:mm` in the current year). */
export function formatLibraryDate(value?: string | null): string {
  if (!value) return '—'
  const date = dayjs(value)
  if (!date.isValid()) return '—'
  return date.year() === dayjs().year() ? date.format('MM-DD HH:mm') : date.format('YYYY-MM-DD')
}

/** Strip markdown-heavy todo content so cards read as plain preview text. */
export function plainPreview(text?: string | null): string {
  if (!text) return ''
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~\-[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Parse the raw tags column (JSON array string, comma list or raw text) into chips. */
export function parseLibraryTags(tags?: string | null): string[] {
  if (!tags) return []
  const trimmed = tags.trim()
  if (!trimmed) return []
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (Array.isArray(parsed)) {
      return parsed.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '')
    }
  } catch {
    // Fall through to comma-separated parsing.
  }
  return trimmed
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
}

/* ──────────── Persisted active library ──────────── */

export function readStoredActiveLibraryId(): number | null {
  try {
    const raw = window.localStorage.getItem(LIBRARY_ACTIVE_STORAGE_KEY)
    const parsed = raw ? Number(raw) : NaN
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  } catch {
    return null
  }
}

export function storeActiveLibraryId(id: number): void {
  try {
    window.localStorage.setItem(LIBRARY_ACTIVE_STORAGE_KEY, String(id))
  } catch {
    // Storage may be unavailable; the in-memory selection still works for this session.
  }
}

/* ──────────── Snapshot tree helpers ──────────── */

export function childFolders(
  folders: LibraryFolderRow[],
  parentId: number | null
): LibraryFolderRow[] {
  return folders
    .filter((folder) => folder.parent_id === parentId)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id)
}

export function directEntries(
  entries: LibraryItemRow[],
  folderId: number | null
): LibraryItemRow[] {
  return entries
    .filter((entry) => entry.folder_id === folderId)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.entry_id - b.entry_id)
}

/** Pre-order descendant entries of a folder: direct entries first, then child folders recursively. */
export function descendantEntries(
  folderId: number,
  folders: LibraryFolderRow[],
  entries: LibraryItemRow[],
  visited = new Set<number>()
): LibraryItemRow[] {
  if (visited.has(folderId)) return []
  visited.add(folderId)
  const result: LibraryItemRow[] = [...directEntries(entries, folderId)]
  for (const child of childFolders(folders, folderId)) {
    result.push(...descendantEntries(child.id, folders, entries, visited))
  }
  return result
}

export function countFolderItems(
  folderId: number,
  folders: LibraryFolderRow[],
  entries: LibraryItemRow[]
): number {
  return descendantEntries(folderId, folders, entries).length
}

/** Ancestor chain from the top-level folder down to the given folder (inclusive). */
export function folderChain(folders: LibraryFolderRow[], folderId: number | null): LibraryFolderRow[] {
  if (folderId == null) return []
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const chain: LibraryFolderRow[] = []
  const seen = new Set<number>()
  let current = byId.get(folderId) ?? null
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.unshift(current)
    current = current.parent_id == null ? null : (byId.get(current.parent_id) ?? null)
  }
  return chain
}

/**
 * Folder front-paper preview: the first descendant document in pre-order if any; otherwise the
 * folder's own name/summary/tags/cover. Follows name → description → tags → cover → skeleton bars.
 */
export function buildFolderPreview(
  folder: LibraryFolderRow,
  folders: LibraryFolderRow[],
  entries: LibraryItemRow[]
): LibraryFolderPreview {
  const firstDoc = descendantEntries(folder.id, folders, entries).find((entry) => entry.kind === 'doc')
  if (firstDoc) {
    return {
      cover: firstDoc.cover ?? null,
      title: firstDoc.title,
      text: firstDoc.summary ?? undefined,
      tags: parseLibraryTags(firstDoc.tags)
    }
  }
  return {
    cover: folder.image ?? null,
    title: folder.name,
    text: folder.summary ?? undefined,
    tags: parseLibraryTags(folder.tags)
  }
}

export function findEntryByItem(
  entries: LibraryItemRow[],
  kind: 'doc' | 'todo',
  itemId: number
): LibraryItemRow | null {
  return entries.find((entry) => entry.kind === kind && entry.item_id === itemId) ?? null
}

export function activeLibraryFromList(
  libraries: LibraryRow[],
  preferredId: number | null
): LibraryRow | null {
  if (libraries.length === 0) return null
  return libraries.find((library) => library.id === preferredId) ?? libraries[0]
}

export function snapshotLibraryId(snapshot: LibrarySnapshot | null): number | null {
  return snapshot?.library.id ?? null
}
