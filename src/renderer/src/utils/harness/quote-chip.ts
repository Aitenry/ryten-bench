import { TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/core'
import type { QuoteItem } from './quote'

/**
 * Composer quote-chip reconciliation (multiple quotes).
 *
 * The pending quotes are owned by the page, but they are displayed as inline atoms inside the
 * TipTap editor. Keeping the doc edits here (instead of inline in `HarnessInput`) makes the rule
 * testable with a plain TipTap editor and keeps the 3k-line composer component focused on the UI:
 * - one chip per pending quote, inserted at the caret so a new quote no longer jumps to the start;
 * - a removed quote deletes exactly its chip and leaves the others where the user put them;
 * - chips are **not** part of the sent editor text (`QuoteRefNode.renderText` is empty); the page
 *   composes every quote (in attachment order) into the message at send time.
 */

/** ProseMirror attributes of one quote chip (source fields flattened). */
function quoteAttrs(quote: QuoteItem): Record<string, unknown> {
  return {
    quoteId: quote.id,
    text: quote.text,
    kind: quote.source?.kind ?? 'message',
    path: quote.source?.path ?? null,
    startLine: quote.source?.startLine ?? null,
    endLine: quote.source?.endLine ?? null
  }
}

/** Ids of the quote chips currently in the editor, in document order. */
export function quoteChipIds(editor: Editor): string[] {
  const ids: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'quoteRef') ids.push(String(node.attrs.quoteId ?? ''))
  })
  return ids
}

/** Whether the editor currently carries at least one quote chip. */
export function hasQuoteChip(editor: Editor): boolean {
  return quoteChipIds(editor).length > 0
}

/**
 * Reconcile the editor's quote chips with the page's pending quotes.
 *
 * Dispatch is synchronous: callers that must not treat the edit as a user deletion (the composer's
 * normal attach/remove path) suppress their removal feedback around this call.
 */
export function syncQuoteChips(editor: Editor, quotes: QuoteItem[]): void {
  const { state } = editor
  const quoteNodeType = state.schema.nodes.quoteRef
  if (!quoteNodeType) return

  const desired = new Map(quotes.map((quote) => [quote.id, quote]))
  const existing: { id: string; pos: number; attrs: Record<string, unknown> }[] = []
  state.doc.descendants((node, pos) => {
    if (node.type.name !== 'quoteRef') return
    existing.push({ id: String(node.attrs.quoteId ?? ''), pos, attrs: node.attrs })
  })

  // 1. Delete chips whose quote is gone and refresh the attributes of the rest (all from the end
  //    so earlier positions stay valid).
  let reconcile = state.tr
  for (const chip of [...existing].reverse()) {
    const target = desired.get(chip.id)
    if (!target) {
      reconcile = reconcile.delete(chip.pos, chip.pos + 1)
      continue
    }
    const attrs = quoteAttrs(target)
    if (Object.keys(attrs).some((key) => chip.attrs[key] !== attrs[key])) {
      reconcile = reconcile.setNodeMarkup(chip.pos, undefined, attrs)
    }
  }
  if (reconcile.docChanged) editor.view.dispatch(reconcile)

  // 2. Insert the newly attached quotes at the caret, in attachment order. The page focuses the
  //    composer right after attaching, so the caret is where the user was writing; this is what
  //    replaces the old "always insert at position 1" behavior.
  const present = new Set(quoteChipIds(editor))
  const missing = quotes.filter((quote) => !present.has(quote.id))
  if (missing.length === 0) return

  let insert = editor.state.tr
  let pos = insert.selection.from
  for (const quote of missing) {
    insert = insert.insert(pos, quoteNodeType.create(quoteAttrs(quote)))
    pos += 1
  }
  insert = insert.setSelection(TextSelection.near(insert.doc.resolve(pos)))
  editor.view.dispatch(insert)
}
