/**
 * Active-heading resolution for the notes outline panel (`components/notes/OutlinePanel.tsx`).
 *
 * The panel highlights the heading of the section the reader is currently in: every heading whose
 * top has passed the reading line (the top of the scroll viewport plus a small offset) has been
 * scrolled through, so the last one of them wins.
 *
 * Bug this fixes (reported 2026-12-05: "I scrolled/edited all the way to the bottom, but the
 * outline still highlights the second-to-last heading"): the last heading only becomes active once
 * it crosses the reading line, i.e. after scrolling roughly `ACTIVE_LINE_OFFSET` past it. When the
 * document ends shortly after its last heading — the common case for a closing summary section —
 * the scroll range runs out first, so that heading can never cross the line and the previous
 * section stayed highlighted no matter how far the reader scrolled. Once the body is at the end of
 * its scroll range the last heading is what is on screen, so it is the active one.
 *
 * Kept out of the component because the DOM measurements that feed it (coordsAtPos, scrollHeight)
 * cannot be exercised in the Node unit tests, while the decision itself can (and did get this
 * off-by-one-section wrong). The heading tops are passed as a callback so the caller can measure
 * lazily: the end-of-scroll case needs the last heading only, and the normal case stops measuring
 * at the first heading below the line.
 */

/** Distance from the viewport top at which a heading counts as "reached" (pixels) */
export const ACTIVE_LINE_OFFSET = 96

/** Remaining scroll distance that still counts as "the body is scrolled to the end" (pixels) */
export const BOTTOM_TOLERANCE = 2

export interface OutlineScrollState {
  /** Number of headings in the outline (indices `0..headingCount-1`) */
  headingCount: number
  /** Viewport y of the top edge of heading `index`; `null` when that position is not laid out */
  headingTopAt: (index: number) => number | null
  /** Viewport y of the scroll container's top edge */
  viewportTop: number
  scrollTop: number
  clientHeight: number
  scrollHeight: number
  /** Reading-line offset override (defaults to `ACTIVE_LINE_OFFSET`) */
  lineOffset?: number
  /** End-of-scroll tolerance override (defaults to `BOTTOM_TOLERANCE`) */
  bottomTolerance?: number
}

/**
 * Index of the heading that is currently active, or `null` when the reader is above the first
 * heading (nothing has been scrolled past yet).
 */
export const resolveActiveHeadingIndex = ({
  headingCount,
  headingTopAt,
  viewportTop,
  scrollTop,
  clientHeight,
  scrollHeight,
  lineOffset = ACTIVE_LINE_OFFSET,
  bottomTolerance = BOTTOM_TOLERANCE
}: OutlineScrollState): number | null => {
  if (headingCount <= 0) return null

  /* At the end of the scroll range the last heading wins: it is visible, but may sit too far down
     to ever cross the reading line (see the module comment). A body that does not scroll at all is
     not "at the bottom" — the whole document is simply visible from the top; the same guard keeps
     a 1-2px subpixel overflow (scrollHeight rounding) from looking like the end of a long body. */
  const maxScroll = scrollHeight - clientHeight
  if (maxScroll > bottomTolerance && maxScroll - scrollTop <= bottomTolerance) {
    for (let index = headingCount - 1; index >= 0; index -= 1) {
      if (headingTopAt(index) != null) return index
    }
    return null
  }

  const line = viewportTop + lineOffset
  let active: number | null = null
  for (let index = 0; index < headingCount; index += 1) {
    const top = headingTopAt(index)
    if (top == null) continue
    if (top <= line) {
      active = index
    } else {
      /* Headings are in document order, so the first one below the line ends the scan */
      break
    }
  }
  return active
}
