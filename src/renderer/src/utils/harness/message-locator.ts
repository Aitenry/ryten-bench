/**
 * Pure active-turn logic for the conversation turn locator (the tick rail on the right of the
 * message area, see components/harness/MessageLocator.tsx).
 *
 * Historically the "current turn" was one rule: **the nearest question above the viewport top**
 * (`offset <= scrollTop + PROBE_OFFSET`). That rule alone is wrong at the bottom of a
 * conversation whose newest answer is shorter than the viewport: at maximum scrollTop the newest
 * question is still *below* the probe line, so the tick stayed on the second-to-last turn while
 * the reader was looking at the last one (user report 2026-12-01: "I already scrolled to the
 * bottom, but the rail still points at the second-to-last item — there is too little content").
 * With no overflow at all the old rule pinned the first turn forever.
 *
 * The rule therefore has two branches:
 *  - at the bottom (including "everything fits, nothing to scroll") the reader is on the newest
 *    turn, so the last tick wins;
 *  - otherwise the probe rule stands: the last question that already reached the top of the
 *    viewport (with a small downward tolerance) is the turn being read.
 *
 * This module is DOM-free on purpose: the geometry is passed in, so the rule can be asserted
 * offline (tests/message-locator.test.mts) without a layout engine.
 */

/** Downward tolerance (px) when deciding whether a question has reached the viewport top */
export const TURN_PROBE_OFFSET = 24

/**
 * Distance from the bottom (px) that still counts as "at the bottom".
 *
 * Mirrors the chat area's own at-bottom threshold (HarnessMessageArea's STICK_THRESHOLD), so the
 * highlighted tick and the "back to bottom" button flip at the same moment; it also absorbs
 * fractional scrollTop values reported by the compositor at the end of a smooth scroll.
 */
export const TURN_BOTTOM_TOLERANCE = 10

export interface TurnOffset {
  /** Index of the turn's question in the message list */
  index: number
  /** Absolute offset (px) of that question inside the scroll content; entries are ascending */
  offset: number
}

export interface TurnViewport {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

/**
 * Index in `messages` of the question the locator marks as current; -1 when there is no turn.
 *
 * `offsets` is expected in ascending order (the locator measures the turns in message order).
 */
export function resolveActiveTurn(offsets: readonly TurnOffset[], viewport: TurnViewport): number {
  if (offsets.length === 0) return -1
  const newest = offsets[offsets.length - 1].index
  const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
  if (viewport.scrollTop >= maxScrollTop - TURN_BOTTOM_TOLERANCE) return newest

  const probe = viewport.scrollTop + TURN_PROBE_OFFSET
  let active = offsets[0].index
  for (const turn of offsets) {
    if (turn.offset <= probe) active = turn.index
  }
  return active
}
