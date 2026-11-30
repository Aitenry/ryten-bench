import type { WorkspaceFileIndexEntry } from '../../api/harness'

/** Longer text after `@` is treated as normal prose instead of a file filter */
export const MENTION_QUERY_MAX_CHARS = 64

/**
 * Parse an `@file` mention that ends at the caret (`textBeforeCaret` = everything before the caret).
 *
 * Unlike `/`, the file picker opens **anywhere** in the input (user request 2026-11-30):
 * - the `@` must start the input or follow whitespace, so `name@example.com` stays plain text;
 * - the query is everything up to the caret, may contain `/` for a path filter, and must not
 *   contain whitespace — typing a space means the mention is finished;
 * - an over-long token is prose again (an `@` in code, a long address…).
 * Returns null when the caret is not inside a mention.
 */
export function parseMentionQuery(textBeforeCaret: string): string | null {
  const match = /(?:^|[\s\u3000])@([^\s@]*)$/.exec(textBeforeCaret)
  if (!match) return null
  const query = match[1]
  return query.length > MENTION_QUERY_MAX_CHARS ? null : query
}

/**
 * Listing for the composer's `@` file reference picker.
 *
 * The picker is a **hierarchical browser**, not a flat search (user feedback 2026-11-30: "你没有
 * 按照目录层级来显示，你直接遍历了，我需要 tab 进入目录才显示下一个文件"):
 * - the plain `@` lists the workspace root's own entries (folders first, then files);
 * - a query ending in `/` (`@docs/`, produced by Tab on that folder) lists that folder's direct
 *   children, one level at a time;
 * - text after the last `/` filters that level by name prefix only (`@docs/re` → readers of
 *   `docs/`); files in subfolders are reached by entering them, never by flattening the tree.
 *
 * Kept outside the menu component so both the panel (rendering) and the input (keyboard highlight)
 * use exactly the same order, and so it can be unit-tested without mounting React.
 */
export const FILE_MENTION_MAX_ROWS = 60

export function rankWorkspaceFiles(
  entries: WorkspaceFileIndexEntry[],
  query: string,
  limit = FILE_MENTION_MAX_ROWS
): WorkspaceFileIndexEntry[] {
  const q = query.trim().toLowerCase()
  const lastSlash = q.lastIndexOf('/')
  const dirPrefix = lastSlash >= 0 ? q.slice(0, lastSlash + 1) : ''
  const leaf = lastSlash >= 0 ? q.slice(lastSlash + 1) : q

  const children: WorkspaceFileIndexEntry[] = []
  for (const entry of entries) {
    const relPath = entry.relPath.toLowerCase()
    if (!relPath.startsWith(dirPrefix)) continue
    const rest = relPath.slice(dirPrefix.length)
    // Direct children only: deeper entries are reached by Tab-ing into their folder
    if (!rest || rest.includes('/')) continue
    // Prefix match on this level's names (middle-of-name search would be a flat search again)
    if (leaf && !rest.startsWith(leaf)) continue
    children.push(entry)
  }
  children.sort(
    (a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name)
  )
  return children.slice(0, limit)
}


