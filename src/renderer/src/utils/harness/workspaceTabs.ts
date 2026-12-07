/**
 * Tab-strip rules for the right-hand workspace panel.
 *
 * The panel has one pinned leading tab (the file explorer) followed by the open file tabs. These
 * rules are pure so they can be unit-tested without a DOM; WorkspacePanel wires them to state.
 */

/** Tab key of the pinned explorer tab (cannot collide with a file path) */
export const WORKSPACE_EXPLORER_TAB = 'workspace:explorer'

/**
 * The pinned explorer tab offers a close button only when no file tab is left.
 *
 * With files open the explorer is the navigation anchor and stays; closing the last file returns
 * to it, and only then can the user dismiss the whole panel from the explorer tab.
 */
export function canCloseExplorerTab(fileTabCount: number): boolean {
  return fileTabCount <= 0
}

/** Input for {@link activeTabAfterClose} (the file list is the state **before** the close) */
export interface ActiveTabAfterCloseInput {
  /** Open file paths before the close, in tab order */
  openPaths: string[]
  /** Path of the tab being closed */
  closedPath: string
  /** Tab key active before the close (`WORKSPACE_EXPLORER_TAB` or a file path) */
  activeKey: string
}

/**
 * Tab key to activate after closing one file tab.
 *
 * Closing a background tab keeps the current tab. Closing the active tab activates the tab that
 * takes its slot (or the previous one at the end); closing the last file returns to the pinned
 * explorer tab instead of leaving an empty editor.
 */
export function activeTabAfterClose(input: ActiveTabAfterCloseInput): string {
  const { openPaths, closedPath, activeKey } = input
  if (activeKey !== closedPath) return activeKey
  const index = openPaths.indexOf(closedPath)
  const remaining = openPaths.filter((path) => path !== closedPath)
  if (remaining.length === 0) return WORKSPACE_EXPLORER_TAB
  const nextIndex = index < 0 ? 0 : Math.min(index, remaining.length - 1)
  return remaining[nextIndex]
}
