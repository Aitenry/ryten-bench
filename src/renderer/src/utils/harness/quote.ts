/**
 * Quote helpers for "select text in a message → quote it into the composer".
 *
 * The quoted text travels with the user message as a Markdown blockquote:
 *
 * ```
 * > selected text
 *
 * the question the user typed
 * ```
 *
 * That keeps the model context, the database row and the rendered bubble in one format: the
 * assistant reads it as a standard quote, `UserMessage` renders it as a quote block, and no schema
 * or IPC change is needed. The helpers here are intentionally pure so the parsing rules can be
 * tested without React or the DOM.
 */

/**
 * Upper bound for one quote.
 *
 * A selection inside a long answer can be tens of thousands of characters; forwarding all of it
 * would double the prompt without adding context. Keeping a generous bound still accepts a whole
 * section of an answer while protecting the request size.
 */
export const QUOTE_MAX_CHARS = 12000

/**
 * Normalize a raw DOM selection into the stored quote text:
 * - CRLF/CR line endings become `\n`;
 * - trailing whitespace on each line is removed (browsers include it when a selection ends at a
 *   line break);
 * - leading/trailing blank lines are dropped;
 * - the result is capped at `QUOTE_MAX_CHARS`, with an ellipsis marking a cut.
 *
 * Leading whitespace is preserved on purpose: it carries code indentation.
 */
export function normalizeQuoteText(raw: string): string {
  const collapsed = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '')
  if (collapsed.length <= QUOTE_MAX_CHARS) return collapsed
  let cut = collapsed.slice(0, QUOTE_MAX_CHARS)
  // Do not split a surrogate pair (an emoji at the boundary would render as a replacement glyph)
  const lastCode = cut.charCodeAt(cut.length - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut.trimEnd()}…`
}

/** Render quote text as a Markdown blockquote; empty lines stay inside the quote as a bare `>`. */
export function formatQuoteBlock(quote: string): string {
  return normalizeQuoteText(quote)
    .split('\n')
    .map((line) => (line.trim().length === 0 ? '>' : `> ${line}`))
    .join('\n')
}

/**
 * Compose the content that is persisted and sent: the quote block first, then the user's own
 * question, separated by one blank line. An empty quote returns the trimmed body unchanged.
 */
export function composeQuotedMessage(body: string, quote?: string | null): string {
  const trimmedBody = body.trim()
  const normalized = quote ? normalizeQuoteText(quote) : ''
  if (!normalized) return trimmedBody
  const block = formatQuoteBlock(normalized)
  return trimmedBody ? `${block}\n\n${trimmedBody}` : block
}

export interface QuotedContentParts {
  /** Selected text carried by this message; null when the content has no leading quote block */
  quote: string | null
  /** The question the user typed (content without the quote block) */
  body: string
}

/**
 * Split a stored user message back into its quote and its body.
 *
 * Only the canonical shape written by `composeQuotedMessage` is recognized: every leading line is
 * `>` or `> …`, and the block ends at the end of the content or after exactly one blank line. A
 * body that merely starts with `>` and continues directly on the next line (no separator) is left
 * untouched, so ordinary typed text is not reinterpreted as a quote.
 */
export function splitQuotedContent(content: string): QuotedContentParts {
  const normalized = content.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const quoteLines: string[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line === '>') quoteLines.push('')
    else if (line.startsWith('> ')) quoteLines.push(line.slice(2))
    else break
    index += 1
  }
  if (quoteLines.length === 0) return { quote: null, body: normalized }
  if (index < lines.length && lines[index] !== '') {
    return { quote: null, body: normalized }
  }
  if (index < lines.length) index += 1
  const quote = quoteLines.join('\n').trim()
  if (!quote) return { quote: null, body: normalized }
  return { quote, body: lines.slice(index).join('\n').trim() }
}

/**
 * Source for a conversation title: the typed body when there is one, otherwise the quoted text
 * (a quote-only message must not be titled with raw `>` markers).
 */
export function messageTitleText(content: string): string {
  const { quote, body } = splitQuotedContent(content)
  return (body || quote || content).replace(/\s+/g, ' ').trim()
}

export interface QuoteButtonAnchor {
  top: number
  bottom: number
  left: number
}

export interface QuoteButtonBounds {
  top: number
  bottom: number
  left: number
  right: number
}

export interface QuoteButtonPosition {
  top: number
  left: number
}

/**
 * Place the floating "quote text" button next to a selection.
 *
 * Preferred position is just above the first selected line, left-aligned with it; when there is no
 * room above (the selection is at the top of the visible area) it flips below. The result is
 * clamped inside `bounds` so the button is never half outside the message area or over the edge of
 * a narrow window. Pure geometry, so the clamping rules are unit-tested.
 */
export function computeQuoteButtonPosition(input: {
  anchor: QuoteButtonAnchor
  bounds: QuoteButtonBounds
  size: number
  /** Space between the selection and the button */
  gap?: number
  /** Minimum space between the button and the bounds edge */
  edge?: number
}): QuoteButtonPosition {
  const { anchor, bounds, size } = input
  const gap = input.gap ?? 6
  const edge = input.edge ?? 4
  const minLeft = bounds.left + edge
  const maxLeft = Math.max(minLeft, bounds.right - size - edge)
  const left = Math.min(Math.max(anchor.left, minLeft), maxLeft)
  const minTop = bounds.top + edge
  const maxTop = Math.max(minTop, bounds.bottom - size - edge)
  const above = anchor.top - gap - size
  const below = anchor.bottom + gap
  const top = above >= minTop ? above : Math.min(Math.max(below, minTop), maxTop)
  return { top, left }
}
