/**
 * Selection-scope helpers shared by the Markdown editor UI.
 *
 * `editor.isActive('table')` answers “does the selection touch the table node?”. That is true even
 * when the selection only *contains* a table (document-wide selection, table node selection), while
 * the row/column commands in the floating bubble need a selection that can be resolved inside a
 * cell. Keeping this decision pure makes it testable without a browser.
 */
export interface ActiveNodeProbe {
  isActive(name: string): boolean
}

/** Minimal shape of a resolved ProseMirror position needed for the code-block check. */
export interface ParentNodeProbe {
  $from: { parent: { type: { name: string } } }
}

/** True only when the selection is inside a table cell/header, where row/column actions apply. */
export function isEditingTable(editor: ActiveNodeProbe): boolean {
  return (
    editor.isActive('table') && (editor.isActive('tableCell') || editor.isActive('tableHeader'))
  )
}

/**
 * Code blocks store literal text and forbid marks, so bold/italic/link/highlight actions are
 * no-ops there. The floating formatting menu should not appear for such a selection.
 */
export function isCodeBlockSelection(selection: ParentNodeProbe): boolean {
  return selection.$from.parent.type.name === 'codeBlock'
}
