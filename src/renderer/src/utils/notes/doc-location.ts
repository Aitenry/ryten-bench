/**
 * Helpers that turn a document's knowledge-base links into the selection context used by the
 * notes tree and the breadcrumb.
 *
 * A document can be linked into several directories (`directory_documents` is many-to-many).
 * `getDirectoriesByDocId` returns them in `(sort_order, id)` link display order, so the first row is
 * a stable choice when a document was archived several times (the common case is exactly one link).
 * `documentId`-only callers (the chat deliverable card, the tree search) use these helpers to
 * recover that context instead of opening the document as an unarchived library document.
 */
import type { WikiDirectoryRow } from '../../../../shared/notes/types'
import type { DocSourceInfo } from '../../types/notes'

/** First archive directory in link display order, or null when the document is not archived. */
export function pickArchiveDirectory(dirs: WikiDirectoryRow[]): WikiDirectoryRow | null {
  return dirs.length > 0 ? dirs[0] : null
}

/**
 * Root-to-leaf directory ids that must be expanded to reveal `dirId`.
 *
 * Empty when the directory is not part of `dirs`; a directory whose parent is missing still
 * yields itself, so the row becomes visible even if the tree data is incomplete. Cycles (which the
 * FK cannot prevent for legacy rows) stop at the first repeated id.
 */
export function directoryAncestorIds(dirs: WikiDirectoryRow[], dirId: number): number[] {
  const byId = new Map(dirs.map((dir) => [dir.id, dir]))
  const chain: number[] = []
  const seen = new Set<number>()
  let current = byId.get(dirId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.unshift(current.id)
    current = current.parent_id == null ? undefined : byId.get(current.parent_id)
  }
  return chain
}

/** Breadcrumb/selection source for a document opened through one of its archive directories. */
export function toDocSource(dir: WikiDirectoryRow, wikiTitle?: string): DocSourceInfo {
  return {
    wikiId: dir.wiki_id,
    dirId: dir.id,
    dirName: dir.name,
    wikiTitle
  }
}
