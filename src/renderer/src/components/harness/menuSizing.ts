/**
 * Shared geometry for the two floating menus in the top bar (collaboration / background jobs).
 *
 * They must share the same right edge and width so switching between them does not resize the
 * surface: 396px is the compact default, 34vw lets it grow with wide pages, 620px caps it.
 * The height follows the viewport (72vh) but is capped at 760px so the menu never fills the page.
 */
export const HARNESS_MENU_WIDTH = 'clamp(396px, 34vw, 620px)'
export const HARNESS_MENU_MAX_HEIGHT = 'min(72vh, 760px)'
