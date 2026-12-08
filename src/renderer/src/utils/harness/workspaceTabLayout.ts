/**
 * Pure layout/interaction rules for the workspace tab strip (no React).
 *
 * The strip is a browser-style tab bar: a pinned explorer tab followed by file tabs, uniform tab
 * widths that shrink to a readable minimum and then scroll horizontally, plus close-group and
 * keyboard navigation rules. Keeping the maths here makes the UI testable without a DOM.
 *
 * The strip's height is not here: it is the shared top-bar height
 * (`utils/harness/topBarLayout.ts`) so it lines up with the conversation header.
 */

/** Minimal shape the tab strip needs from an open file (OpenFile satisfies it structurally) */
export interface WorkspaceTabFile {
  path: string
  name: string
  isDirty: boolean
  readOnly?: boolean
}
/** Browser-style tab height, vertically centred in the strip */
export const WORKSPACE_TAB_HEIGHT = 32
/** Narrowest a tab may get before the strip starts scrolling (wide enough for a readable name) */
export const WORKSPACE_TAB_MIN_WIDTH = 112
/** Widest a tab may get when only a few are open */
export const WORKSPACE_TAB_MAX_WIDTH = 200
/** Gap between the rounded tab rectangles */
export const WORKSPACE_TAB_GAP = 4

export interface WorkspaceTabLayout {
  /** Uniform width of every file tab */
  tabWidth: number
  /** Gap used between tabs */
  gap: number
  /** Total width of the file-tab track (tabs + gaps) */
  trackWidth: number
  /** Maximum useful horizontal scroll offset (0 = everything fits) */
  maxScrollLeft: number
  /** Whether the track is wider than the viewport */
  overflows: boolean
}

/**
 * Compute the browser-style uniform tab width.
 *
 * - Few tabs: capped at `maxWidth` (they do not grow infinitely);
 * - More tabs: shrink evenly down to `minWidth`;
 * - Past that: stay at `minWidth` and overflow into horizontal scrolling.
 *
 * A not-yet-measured viewport (0) falls back to max width so the first paint is not a row of
 * zero-width tabs; the ResizeObserver immediately replaces it with the real layout.
 */
export function computeWorkspaceTabLayout(input: {
  viewportWidth: number
  tabCount: number
  minWidth?: number
  maxWidth?: number
  gap?: number
}): WorkspaceTabLayout {
  const viewport = Math.max(0, Math.floor(input.viewportWidth))
  const count = Math.max(0, Math.floor(input.tabCount))
  const min = Math.max(1, Math.floor(input.minWidth ?? WORKSPACE_TAB_MIN_WIDTH))
  const max = Math.max(min, Math.floor(input.maxWidth ?? WORKSPACE_TAB_MAX_WIDTH))
  const gap = Math.max(0, Math.floor(input.gap ?? WORKSPACE_TAB_GAP))
  if (count === 0) {
    return { tabWidth: 0, gap, trackWidth: 0, maxScrollLeft: 0, overflows: false }
  }
  if (viewport === 0) {
    const trackWidth = max * count + gap * (count - 1)
    return { tabWidth: max, gap, trackWidth, maxScrollLeft: 0, overflows: false }
  }
  const gapsWidth = gap * (count - 1)
  const perTab = Math.floor((viewport - gapsWidth) / count)
  const tabWidth = Math.max(min, Math.min(max, perTab))
  const trackWidth = tabWidth * count + gapsWidth
  return {
    tabWidth,
    gap,
    trackWidth,
    maxScrollLeft: Math.max(0, trackWidth - viewport),
    overflows: trackWidth > viewport
  }
}

/** Keep a horizontal scroll offset inside the real scroll range */
export function clampTabScroll(scrollLeft: number, maxScrollLeft: number): number {
  return Math.min(Math.max(0, scrollLeft), Math.max(0, maxScrollLeft))
}

/**
 * Wheel-to-horizontal delta.
 *
 * Browsers translate a vertical wheel over a horizontal tab strip; native horizontal deltas win
 * when present (trackpads send both).
 */
export function tabWheelDelta(deltaY: number, deltaX: number): number {
  return Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY
}

/**
 * Scroll offset that brings one tab fully into view with the smallest movement.
 *
 * Returns the clamped offset (unchanged when the tab is already visible).
 */
export function scrollTabIndexIntoView(input: {
  index: number
  tabWidth: number
  viewportWidth: number
  scrollLeft: number
  maxScrollLeft: number
  gap?: number
}): number {
  const { index, tabWidth, viewportWidth, scrollLeft, maxScrollLeft } = input
  if (index < 0 || tabWidth <= 0 || viewportWidth <= 0) {
    return clampTabScroll(scrollLeft, maxScrollLeft)
  }
  const gap = Math.max(0, Math.floor(input.gap ?? 0))
  const left = index * (tabWidth + gap)
  const right = left + tabWidth
  if (left < scrollLeft) return clampTabScroll(left, maxScrollLeft)
  if (right > scrollLeft + viewportWidth) {
    return clampTabScroll(right - viewportWidth, maxScrollLeft)
  }
  return clampTabScroll(scrollLeft, maxScrollLeft)
}

/**
 * Move one file tab before `beforePath` (null = to the end).
 *
 * Used by drag & drop. The pinned explorer tab is not part of this list. Returns the original
 * array when the move is a no-op, so React can skip a re-render.
 */
export function moveTabBefore<T extends { path: string }>(
  files: readonly T[],
  fromPath: string,
  beforePath: string | null
): T[] {
  const fromIndex = files.findIndex((file) => file.path === fromPath)
  if (fromIndex < 0) return files as T[]
  if (beforePath === fromPath) return files as T[]
  const moving = files[fromIndex]
  const without = files.filter((_, index) => index !== fromIndex)
  const targetIndex = beforePath == null ? -1 : without.findIndex((f) => f.path === beforePath)
  const insertAt = targetIndex < 0 ? without.length : targetIndex
  const next = [...without.slice(0, insertAt), moving, ...without.slice(insertAt)]
  const unchanged =
    next.length === files.length && next.every((file, index) => file.path === files[index].path)
  return unchanged ? (files as T[]) : next
}

/** Paths of every file except the kept one (context menu: close other tabs) */
export function pathsExcept(files: readonly { path: string }[], keepPath: string): string[] {
  return files.filter((file) => file.path !== keepPath).map((file) => file.path)
}

/** Paths of every file to the right of `path` (context menu: close tabs to the right) */
export function pathsToRight(files: readonly { path: string }[], path: string): string[] {
  const index = files.findIndex((file) => file.path === path)
  return index < 0 ? [] : files.slice(index + 1).map((file) => file.path)
}

/**
 * Next/previous tab key with wrap-around (browser tab-strip keyboard navigation).
 *
 * `keys` includes the pinned explorer tab key when present.
 */
export function adjacentTabKey(
  keys: readonly string[],
  current: string,
  direction: 1 | -1
): string | null {
  if (keys.length === 0) return null
  const index = keys.indexOf(current)
  if (index < 0) return keys[0] ?? null
  return keys[(index + direction + keys.length) % keys.length] ?? null
}

/** First / last tab key (Home / End) */
export function edgeTabKey(keys: readonly string[], edge: 'first' | 'last'): string | null {
  if (keys.length === 0) return null
  return edge === 'first' ? (keys[0] ?? null) : (keys[keys.length - 1] ?? null)
}

/**
 * Clamp a fixed-position popup so it stays inside the viewport.
 *
 * Context menus / the all-tabs panel are rendered in a body portal; without clamping, a tab near
 * the right or bottom edge would open a menu partly off-screen.
 */
export function clampPopupPosition(input: {
  x: number
  y: number
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  padding?: number
}): { x: number; y: number } {
  const padding = input.padding ?? 8
  const maxX = Math.max(padding, input.viewportWidth - input.width - padding)
  const maxY = Math.max(padding, input.viewportHeight - input.height - padding)
  const x = Math.min(Math.max(padding, input.x), maxX)
  let y = Math.min(Math.max(padding, input.y), maxY)
  // If the menu does not fit below the anchor, place it above (context menus open upward at the
  // bottom of the screen rather than being clipped).
  if (input.y + input.height + padding > input.viewportHeight) {
    y = Math.max(padding, input.y - input.height)
  }
  return { x, y }
}
