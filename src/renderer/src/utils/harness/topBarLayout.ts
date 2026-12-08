/**
 * Height of the top bar shared by the conversation column and every right-hand panel (px).
 *
 * The conversation header and the right column's panels are separate components in two flex
 * columns, but their first row occupies one horizontal band: the top of the message area and the
 * top of the explorer / terminal / browser body must line up at the seam.
 *
 * The workspace tab strip was redesigned at 42px while the conversation header still used the
 * generic `.shell-topbar` 33px, leaving a 9px step (user report 2026-12-08). The other right-hand
 * panels (start / terminal / browser) still had their own 34 / 40px headers, so switching panels
 * moved the step instead of removing it. Every one of those first rows now reads this constant,
 * and the secondary rows (terminal session tabs, browser address bar) keep their own heights.
 */
export const HARNESS_TOP_BAR_HEIGHT = 42
