/**
 * Closing out tool cards that were still "in progress" when a turn ended.
 *
 * Why this exists (production report, screenshot from the plugin workshop): a `plugin_publish`
 * card kept saying "running…" after the tool had already returned and the assistant had moved on.
 * Tool completion is applied as a *patch* to live state (preparing → executing → completed), and
 * a patch that finds no matching open block is silently dropped; the done event only cleared the
 * loading flag, never the tool phase. So any completion event that is lost — renderer remount,
 * a batch applied to a replaced list, an aborted stream between `executing` and `completed` —
 * left the card spinning forever (the persisted row, when it survived, was just as stale).
 *
 * Rule: once a turn is over nothing can still be running, so a card left in `preparing` /
 * `executing` is closed. This runs on the renderer's settle path (done / lost-turn settle /
 * history load) and on the main process before a turn is persisted, so the database never stores
 * an open card again.
 *
 * Pure and structural on purpose: the renderer `MessageBlock[]`, the main-process accumulator
 * blocks and the persisted JSON column all have this shape, and both processes must agree.
 */

/** Minimal shape of a tool status: the only field this module reads or writes */
export type CloseableToolStatus = 'preparing' | 'executing' | 'completed' | undefined

/** Minimal block shape: a tool card with a status, plus nested sub-agent children */
export interface CloseableToolBlock {
  tool?: { status?: CloseableToolStatus }
  children?: CloseableToolBlock[]
}

/**
 * Return an array where every `preparing` / `executing` tool card became `completed`, recursing
 * into sub-agent `children`.
 *
 * Returns the **same array reference** when there was nothing to close: callers rely on that to
 * avoid new React state for an unchanged message (and the done path keeps its block indices
 * stable for the answer-boundary count).
 *
 * Status only: the output is left untouched (a lost completion has no output to show; if the
 * result was persisted, the next history load renders the real output). The corresponding
 * `status` on a legacy `message.toolCalls` array is not part of rendering and is left alone.
 */
export function closeInProgressToolBlocks<T extends CloseableToolBlock>(blocks: T[]): T[] {
  let changed = false
  const next = blocks.map((block) => {
    let updated = block
    const status = block.tool?.status
    if (status === 'preparing' || status === 'executing') {
      // The spread keeps every other field (output/card/images) intact; only the phase moves.
      updated = { ...block, tool: { ...block.tool, status: 'completed' } } as T
      changed = true
    }
    const children = block.children
    if (Array.isArray(children) && children.length > 0) {
      const closedChildren = closeInProgressToolBlocks(children)
      if (closedChildren !== children) {
        updated = { ...updated, children: closedChildren } as T
        changed = true
      }
    }
    return updated
  })
  return changed ? next : blocks
}

/** Whether a tool card is still shown as running (used by tests and by the close-out predicate) */
export function isToolInProgress(status: CloseableToolStatus): boolean {
  return status === 'preparing' || status === 'executing'
}
