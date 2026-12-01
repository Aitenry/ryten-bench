import { getChunks, getOriginalDoc } from '@codemirror/merge'
import { type EditorState, type Text } from '@codemirror/state'
import type { FileChangeView } from '../../types/harness/file-change'

/** Diff size: chunk count / added lines / removed lines */
export interface MergeStats {
  chunks: number
  added: number
  removed: number
  /** False only for the record fallback when the stored numbers are a rough estimate */
  exact: boolean
}

/**
 * The **single algorithm** behind the stats line in the diff toolbar
 * (`{{count}} changes · +{{added}} −{{removed}}`).
 *
 * It is extracted as a pure function so it can be verified outside React.
 *
 * Line math (this used to over-count additions by exactly one per chunk): a `Chunk`'s A/B range
 * starts at the first changed line and its `to` is **1 past the end of the last changed line**
 * (`Chunk.endA`/`endB` are the safe "last character" positions). Counting
 * `endLine - startLine + 1` is therefore correct; the old `lineAt(to).number ... + 1`
 * double-counted the next line whenever the chunk ended on a line boundary.
 *
 * The A side is read from `getOriginalDoc(state)` rather than a prop: accepting a chunk rewrites
 * the merge view's internal original document, so a stale prop would corrupt removed counts after
 * per-hunk decisions.
 *
 * The only "cannot compute the diff" case: **no merge view** (a command-captured record without a
 * before image). The change record's own stats are used, with its `exact` flag.
 */
export function computeMergeStats(
  state: EditorState | null,
  fallback: Pick<FileChangeView, 'added' | 'removed' | 'exact'>
): MergeStats {
  // No editor instance (first frame): honestly report 0, do not claim the record's numbers
  if (!state) return { chunks: 0, added: 0, removed: 0, exact: true }

  const result = getChunks(state)
  // No merge view (unifiedMergeView not mounted): fall back to the stats carried by the record.
  // The chunk count is 1: this record semantically is **one whole** change (the entire file is
  // added/removed), and reporting 0 would contradict "+14".
  if (!result || !Array.isArray(result.chunks)) {
    return {
      chunks: 1,
      added: fallback.added,
      removed: fallback.removed,
      exact: fallback.exact
    }
  }

  const doc = state.doc
  const original: Text = getOriginalDoc(state)
  let added = 0
  let removed = 0
  for (const chunk of result.chunks) {
    if (chunk.toA > chunk.fromA) {
      const startLine = original.lineAt(Math.min(chunk.fromA, original.length)).number
      const endLine = original.lineAt(Math.min(chunk.endA, original.length)).number
      removed += endLine - startLine + 1
    }
    if (chunk.toB > chunk.fromB) {
      const startLine = doc.lineAt(Math.min(chunk.fromB, doc.length)).number
      const endLine = doc.lineAt(Math.min(chunk.endB, doc.length)).number
      added += endLine - startLine + 1
    }
  }
  return { chunks: result.chunks.length, added, removed, exact: true }
}
