/**
 * Height of the notes top bar shared by the breadcrumb header and every right-hand notes panel
 * (px): the document outline/properties panel and the knowledge-graph entity-details panel.
 *
 * The breadcrumb and the right panels live in separate flex columns of `NotesView`; their first
 * row must occupy the same horizontal band so the hairline divider and body seam stay aligned
 * (user feedback 2026-12-16: the panel header was shorter than the breadcrumb header, leaving a
 * visible step on both the outline and the entity-details panels).
 *
 * Height is border-box: 48px content band (fits the 28px library topbar buttons centred) plus
 * the 1px bottom hairline.
 */
export const NOTES_TOP_BAR_HEIGHT = 49
