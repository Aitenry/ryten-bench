/**
 * Shared copy contract for the two top-bar menu entries (collaboration / background jobs).
 *
 * In a narrow window the entries collapse to icons and their visible title / summary disappear
 * (`assets/main.css`, container query on `.harness-topbar`). The button keeps this full wording in
 * `aria-label` and `title`, so screen readers and hover tooltips still explain the entry and its
 * counts.
 */
export const topBarEntryAriaLabel = (title: string, summary: string): string =>
  `${title} · ${summary}`
