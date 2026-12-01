/**
 * Adaptive toolbar layout of the file diff panel (`components/harness/FileDiffView.tsx`).
 *
 * The old implementation subtracted only the button group from the panel width, so the text
 * segments and their gaps were never accounted for and the rightmost buttons were clipped by
 * `overflow-hidden` (audit U01). Here every segment is measured (widths of hidden segments are
 * cached by the caller) and the layout yields in a fixed priority order:
 * source -> stats -> unsaved -> decisions -> accept/reject/reset/history into an overflow menu.
 * The primary actions (prev / next / keep all / revert all) are always rendered.
 *
 * The algorithm is pure so it can be exercised without React/DOM: the component measures the
 * toolbar, builds `DiffToolbarLayoutInput` and calls `computeDiffToolbarLayout`.
 */

/** Text segments that can hide, in yield order (first hidden first) */
export type DiffTextSegmentKey = 'source' | 'stats' | 'dirty' | 'decisions'

/** Overflow level of the secondary actions */
export type DiffToolbarOverflow = 'none' | 'history' | 'review' | 'hidden'

/** Chosen layout: which text segments hide and where the secondary actions go */
export interface DiffToolbarLayout {
  hidden: DiffTextSegmentKey[]
  overflow: DiffToolbarOverflow
}

/** Everything the fit algorithm needs to know about the current toolbar */
export interface DiffToolbarLayoutInput {
  /** Toolbar width available for content (container width minus padding) */
  available: number
  /** Measured natural width per text segment (missing = not measured yet, counted as 0) */
  textWidths: Partial<Record<DiffTextSegmentKey, number>>
  /** Measured width of the "n/m" hunk label (0 = fall back to the estimate) */
  hunkWidth: number
  /** Live review: accept/reject/reset exist (and may move into the overflow menu) */
  canEdit: boolean
  /** At least one hunk decision was made: the reset button and the decisions segment exist */
  hasDecisions: boolean
  /** Unsaved indicator segment is visible */
  isDirty: boolean
  /** Pending changes exist for the file: keep-all/revert-all buttons are rendered */
  hasPending: boolean
  /** Hunk count: the hunk label only exists when there is at least one hunk */
  chunkCount: number
}

/** Text segments in DOM order (also the order they are hidden in) */
export const DIFF_TEXT_SEGMENTS: readonly DiffTextSegmentKey[] = [
  'source',
  'stats',
  'dirty',
  'decisions'
]

/** Horizontal padding of the toolbar (`px-3` on both sides), subtracted from the container width */
export const DIFF_TOOLBAR_PADDING = 24

/* Icon button box, the gap between buttons in one group and the gap between toolbar members */
const BUTTON_WIDTH = 24
const BUTTON_GAP = 6
const TOOLBAR_GAP = 8
/* Divider between the hunk navigation group and the review actions */
const DIVIDER_WIDTH = 1
/* Fallback width of the "n/m" hunk label before it has been measured once */
const HUNK_LABEL_ESTIMATE = 34

/**
 * Width one layout needs.
 *
 * "dirty" and "decisions" only exist while they have content; counting their cached width when
 * they are absent would hide the source label too early.
 */
export function diffToolbarRequiredWidth(
  layout: DiffToolbarLayout,
  input: DiffToolbarLayoutInput
): number {
  let visibleSegments = 0
  let textWidth = 0
  for (const key of DIFF_TEXT_SEGMENTS) {
    const present =
      key === 'dirty' ? input.isDirty : key === 'decisions' ? input.hasDecisions : true
    if (!present || layout.hidden.includes(key)) continue
    visibleSegments += 1
    textWidth += input.textWidths[key] ?? 0
  }
  let memberCount = 0
  let memberWidth = 0
  const add = (width: number): void => {
    memberCount += 1
    memberWidth += width
  }
  add(BUTTON_WIDTH) // previous
  add(BUTTON_WIDTH) // next
  if (input.canEdit && layout.overflow !== 'review') {
    if (layout.overflow === 'none' && input.chunkCount > 0) {
      add(input.hunkWidth || HUNK_LABEL_ESTIMATE)
    }
    add(BUTTON_WIDTH) // accept
    add(BUTTON_WIDTH) // reject
    if (layout.overflow === 'none' && input.hasDecisions) add(BUTTON_WIDTH) // reset decisions
  }
  add(DIVIDER_WIDTH)
  if (input.hasPending) {
    add(BUTTON_WIDTH) // keep all
    add(BUTTON_WIDTH) // revert all
  }
  if (layout.overflow === 'none')
    add(BUTTON_WIDTH) // history
  else if (layout.overflow !== 'hidden') add(BUTTON_WIDTH) // overflow menu
  const groupWidth = memberWidth + BUTTON_GAP * Math.max(0, memberCount - 1)
  // n visible text segments + one flex spacer + the button group => n + 1 gaps
  return textWidth + groupWidth + TOOLBAR_GAP * (visibleSegments + 1)
}

/**
 * Choose the first candidate layout that fits; falls back to the fully collapsed one.
 *
 * Candidate order (unchanged from the inline version): all text visible -> hide source ->
 * hide source+stats -> ... -> all text hidden with the secondary actions in the history overflow
 * menu -> (canEdit) same, in a dedicated review overflow menu -> (fallback) everything hidden.
 */
export function computeDiffToolbarLayout(input: DiffToolbarLayoutInput): DiffToolbarLayout {
  const candidates: DiffToolbarLayout[] = []
  for (let count = 0; count <= DIFF_TEXT_SEGMENTS.length; count += 1) {
    candidates.push({ hidden: DIFF_TEXT_SEGMENTS.slice(0, count), overflow: 'none' })
  }
  const allHidden: DiffTextSegmentKey[] = [...DIFF_TEXT_SEGMENTS]
  candidates.push({ hidden: allHidden, overflow: 'history' })
  if (input.canEdit) candidates.push({ hidden: allHidden, overflow: 'review' })
  candidates.push({ hidden: allHidden, overflow: 'hidden' })
  return (
    candidates.find((candidate) => diffToolbarRequiredWidth(candidate, input) <= input.available) ??
    candidates[candidates.length - 1]
  )
}

/** Structural comparison of two layouts (used by the component to avoid a state update loop) */
export function diffToolbarLayoutsEqual(a: DiffToolbarLayout, b: DiffToolbarLayout): boolean {
  return (
    a.overflow === b.overflow &&
    a.hidden.length === b.hidden.length &&
    a.hidden.every((key, index) => key === b.hidden[index])
  )
}
