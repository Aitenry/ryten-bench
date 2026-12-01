/**
 * Dialogue row ids of settled turns, indexed by the **temporary** assistant message id the
 * renderer used while streaming.
 *
 * Why this index exists: the renderer gives every streaming bubble a temporary id (`<time>_<topic>_
 * <rand>`), and only learns the real `harness_dialogue` row ids from the `done` event. When that
 * event never reaches the window — the user pressed stop, the stream failed, or the frame was
 * reloaded — the bubble keeps the temporary id. "Delete this exchange" then has no row id to
 * delete, skips the database and removes the bubbles on screen only: they come back on the next
 * load, so the delete looks broken until an app restart (the reloaded rows carry real ids).
 *
 * Keeping the mapping here lets the renderer resolve the row ids at delete time, independent of
 * event delivery. Entries are only in memory: a turn that predates the restart is already loaded
 * from the database with real ids, so there is nothing to resolve.
 */

/** Row ids persisted by one turn (all nullable: an early failure may have saved only the question) */
export interface SettledTurnRows {
  topicId: number
  userDialogueId: number | null
  assistantDialogueId: number | null
  /** Per-segment ids (one segment today; the shape stays so interjections need no protocol change) */
  segments: { messageId: string; dialogueId: number | null }[]
}

/**
 * Upper bound on remembered turns.
 *
 * The key is unique per turn, so evicting the oldest entries can never mis-resolve a live one; the
 * cap only keeps a long-running app from holding an unbounded map (a few hundred turns is far more
 * than the renderer can still show as unsaved bubbles).
 */
export const SETTLED_TURN_ROWS_LIMIT = 500

const rowsByMessageId = new Map<string, SettledTurnRows>()

/** Remember one settled turn (ignores turns without a temporary id: nothing could look them up) */
export function rememberSettledTurnRows(
  messageId: string | undefined,
  rows: SettledTurnRows
): void {
  if (!messageId) return
  rowsByMessageId.set(messageId, rows)
  while (rowsByMessageId.size > SETTLED_TURN_ROWS_LIMIT) {
    const oldest = rowsByMessageId.keys().next().value
    if (oldest === undefined) break
    rowsByMessageId.delete(oldest)
  }
}

/** Row ids of the turn that streamed into `messageId`, or null when that turn is not remembered */
export function settledTurnRows(messageId: string | undefined): SettledTurnRows | null {
  if (!messageId) return null
  return rowsByMessageId.get(messageId) ?? null
}

/** Drop every remembered turn (used by tests and by account data-space switches) */
export function clearSettledTurnRows(): void {
  rowsByMessageId.clear()
}
