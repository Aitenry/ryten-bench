import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { WorkspaceFileIndexEntry } from '../../api/harness'

/** Longer text after `@` is treated as normal prose instead of a file filter */
export const MENTION_QUERY_MAX_CHARS = 64

/**
 * Characters that can end an email's local part. A `@` right after one of them is an address
 * (`name@example.com`) and must stay plain text.
 *
 * Everything else counts as a word start: whitespace, CJK text, CJK punctuation, brackets. The
 * original rule only accepted whitespace, which made the picker unusable in Chinese drafts — no
 * one types a space before `@` in "please check@src" (bug report 2026-12-09: the picker only
 * opened at the very start of the input).
 */
const EMAIL_LOCAL_PART_END = /[A-Za-z0-9._%+-]/

/**
 * Serialize the document text before `from` the way the mention picker sees it.
 *
 * The composer keeps the whole draft in one paragraph: every line break is a `hardBreak` leaf, and
 * file chips are inline atoms. `textBetween` without `leafText` drops both, so "@file" typed at the
 * start of a new line looked like it directly followed the previous line's last character and the
 * picker never opened (bug report 2026-12-09). Hard breaks count as newlines and a chip as its path,
 * matching what `getEditorText` puts into the draft.
 */
export function mentionTextBeforeCaret(doc: ProseMirrorNode, from: number): string {
  return doc.textBetween(0, from, '\n', (node) => {
    if (node.type.name === 'hardBreak') return '\n'
    if (node.type.name === 'fileRef') return node.attrs.path ?? ''
    return ''
  })
}

/**
 * Parse an `@file` mention that ends at the caret (`textBeforeCaret` = everything before the caret).
 *
 * Unlike `/`, the file picker opens **anywhere** in the input (user request 2026-11-30):
 * - the `@` must start the input, follow whitespace, or follow a non-email character (CJK text and
 *   punctuation included), so `name@example.com` stays plain text but `look@src` opens;
 * - the query is everything up to the caret, may contain `/` for a path filter, and must not
 *   contain whitespace — typing a space means the mention is finished;
 * - an over-long token is prose again (an `@` in code, a long address…).
 * Returns null when the caret is not inside a mention.
 */
export function parseMentionQuery(textBeforeCaret: string): string | null {
  const at = textBeforeCaret.lastIndexOf('@')
  if (at < 0) return null
  const query = textBeforeCaret.slice(at + 1)
  // The query may contain `/` (walking into folders) but never whitespace: a space ends the mention
  if (/[\s@]/.test(query)) return null
  if (query.length > MENTION_QUERY_MAX_CHARS) return null
  const preceding = at > 0 ? textBeforeCaret[at - 1] : ''
  if (preceding && EMAIL_LOCAL_PART_END.test(preceding)) return null
  return query
}

/**
 * Listing for the composer's `@` file reference picker.
 *
 * The picker is a **hierarchical browser**, not a flat search (user feedback 2026-11-30: "you did
 * not display the directory hierarchy, you just walked the tree; I need to Tab into a directory
 * before the next file is shown"):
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
