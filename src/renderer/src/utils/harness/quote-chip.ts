import { TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/core'
import type { QuoteItem } from './quote'

/**
 * Composer quote-chip reconciliation.
 *
 * The pending quote is owned by the page, but it is displayed as an inline atom inside the TipTap
 * editor. Keeping the doc edits here (instead of inline in `HarnessInput`) makes the rule testable
 * with a plain TipTap editor and keeps the 3k-line composer component focused on the UI:
 * - at most one chip exists, always at the start of the draft (typed text follows it);
 * - `null` removes the chip;
 * - a changed quote replaces the chip in one transaction.
 *
 * The chip is **not** part of the sent editor text (`QuoteRefNode.renderText` is empty); the page
 * composes the quote + source into the message at send time.
 */

/** Whether the editor currently carries a quote chip. */
export function hasQuoteChip(editor: Editor): boolean {
  let found = false
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'quoteRef') found = true
  })
  return found
}

/**
 * Reconcile the editor's quote chip with the page's pending quote.
 *
 * Dispatch is synchronous: callers that must not treat the edit as a user deletion (the composer's
 * normal attach/clear path) suppress their removal feedback around this call.
 */
export function syncQuoteChip(editor: Editor, quote: QuoteItem | null): void {
  const { state } = editor
  const positions: number[] = []
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'quoteRef') positions.push(pos)
  })
  const quoteNodeType = state.schema.nodes.quoteRef
  if (!quoteNodeType) return
  const current = positions.length === 1 ? state.doc.nodeAt(positions[0]) : null
  const same =
    quote == null
      ? positions.length === 0
      : Boolean(
          current &&
          current.attrs.quoteId === quote.id &&
          current.attrs.text === quote.text &&
          current.attrs.kind === (quote.source?.kind ?? 'message') &&
          (current.attrs.path ?? null) === (quote.source?.path ?? null) &&
          (current.attrs.startLine ?? null) === (quote.source?.startLine ?? null) &&
          (current.attrs.endLine ?? null) === (quote.source?.endLine ?? null)
        )
  if (same) return

  let tr = state.tr
  // Delete from the end so earlier positions stay valid
  for (const pos of positions.reverse()) tr = tr.delete(pos, pos + 1)
  if (quote) {
    const node = quoteNodeType.create({
      quoteId: quote.id,
      text: quote.text,
      kind: quote.source?.kind ?? 'message',
      path: quote.source?.path ?? null,
      startLine: quote.source?.startLine ?? null,
      endLine: quote.source?.endLine ?? null
    })
    // The composer is one paragraph: position 1 is the start of its content, before any text
    if (!tr.doc.firstChild) return
    tr = tr.insert(1, node)
  }
  tr = tr.setSelection(TextSelection.near(tr.doc.resolve(tr.doc.content.size)))
  editor.view.dispatch(tr)
}
