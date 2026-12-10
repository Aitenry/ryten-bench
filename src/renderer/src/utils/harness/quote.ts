/**
 * Quote helpers for "select text → quote it into the composer".
 *
 * The quoted text travels with the user message as a Markdown blockquote. A file quote also carries
 * its source on the first quote line, so the model receives both the file address and the selected
 * line range:
 *
 * ```
 * > [source: src/foo.ts:12-20]
 * > selected text
 *
 * the question the user typed
 * ```
 *
 * That keeps the model context, the database row and the rendered bubble in one format: the
 * assistant reads the source + selected lines as a standard quote, `UserMessage` renders the
 * block, and no schema or IPC change is needed. The helpers here are intentionally pure so the
 * parsing rules can be tested without React or the DOM.
 */

/** Where a quote came from: selected conversation text, or a selection in the file editor. */
export interface QuoteSource {
  kind: 'message' | 'file'
  /** File address (as opened in the editor); present when kind === 'file'. */
  path?: string
  /** 1-based line range inside the file (inclusive); present when kind === 'file'. */
  startLine?: number
  endLine?: number
}

/** Quote content plus its optional source (no id: this is the persisted/sent shape). */
export interface QuoteDraft {
  text: string
  source?: QuoteSource | null
}

/** A quote attached to the composer: the draft plus a transient id used by the editor chip. */
export interface QuoteItem extends QuoteDraft {
  id: string
}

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

/** `[source: <path>:<start>[-<end>]]`, written on the first line of a file quote block. */
const SOURCE_LINE = /^\[source:\s*(.+?)(?::(\d+)(?:-(\d+))?)?\]$/

/**
 * Header line that carries a file address + selected line range to the model.
 *
 * The range is 1-based and inclusive; a single-line selection writes one number. Returns null for
 * conversation quotes (no file source) so their blockquote stays exactly as before.
 */
export function formatQuoteSource(source?: QuoteSource | null): string | null {
  if (!source || source.kind !== 'file' || !source.path) return null
  const path = source.path.trim()
  if (!path) return null
  if (source.startLine == null) return `[source: ${path}]`
  const start = Math.max(1, Math.trunc(source.startLine))
  const end = source.endLine == null ? start : Math.max(start, Math.trunc(source.endLine))
  return `[source: ${path}:${start}${end > start ? `-${end}` : ''}]`
}

/** Compact 1-based line-range label shared by the composer chip and the sent bubble (`L12-20`). */
export function formatQuoteLineRange(
  startLine?: number | null,
  endLine?: number | null
): string {
  if (startLine == null) return ''
  const start = Math.max(1, Math.trunc(startLine))
  const end = endLine == null ? start : Math.max(start, Math.trunc(endLine))
  return end > start ? `L${start}-${end}` : `L${start}`
}

/**
 * Remove the most common Markdown syntax from one source line.
 *
 * Markdown rich-text (WYSIWYG) selections contain the **rendered** text, while the file holds the
 * Markdown source (`**bold**`, `[label](url)`, list markers…). Projecting each line to its visible
 * text lets a rich selection be located in the source without a full Markdown parser. Best effort:
 * unusual inline syntax falls back to "no range" rather than a wrong range.
 */
function projectMarkdownLine(line: string): string {
  let out = line
  out = out.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|(?:[-*+]|\d+[.)])\s+)/, '')
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  out = out.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  out = out.replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
  out = out.replace(/(\*\*|__)(.*?)\1/g, '$2')
  out = out.replace(/(\*|_)(.*?)\1/g, '$2')
  out = out.replace(/~~(.*?)~~/g, '$1')
  out = out.replace(/<[^>]+>/g, '')
  out = out.replace(/\|/g, ' ')
  return out.replace(/\s+/g, ' ').trim()
}

/**
 * Best-effort source line range for a selection made in the Markdown rich-text editor.
 *
 * The result is 1-based/inclusive, matching `QuoteSource`. Returns null when the visible selection
 * cannot be located (the caller still quotes the text with the file address, just without lines).
 */
export function findMarkdownQuoteRange(
  source: string,
  selection: string
): { startLine: number; endLine: number } | null {
  const sourceLines = source.replace(/\r\n?/g, '\n').split('\n')
  const rawSelectionLines = selection
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const selected = rawSelectionLines.join(' ').trim()
  if (!selected) return null

  let text = ''
  /** Source line for every character appended to `text` (including separator spaces) */
  const lineMap: number[] = []
  let pendingParagraphBreak = false
  sourceLines.forEach((line, index) => {
    const plain = projectMarkdownLine(line)
    if (!plain) {
      if (text) pendingParagraphBreak = true
      return
    }
    if (text) {
      text += pendingParagraphBreak ? '\n' : ' '
      lineMap.push(index + 1)
      pendingParagraphBreak = false
    }
    for (const char of plain) {
      text += char
      lineMap.push(index + 1)
    }
  })
  if (!text) return null

  const searchable = text.replace(/\n/g, ' ')
  let index = searchable.indexOf(selected)
  if (index < 0) {
    // Rich selections can span list items / paragraphs whose markers disappear from the visible
    // text; locating the first visible line is still a useful range instead of no range at all.
    const firstLine = rawSelectionLines[0]
    if (!firstLine || firstLine === selected) return null
    index = searchable.indexOf(firstLine)
    if (index < 0) return null
    const startLine = lineMap[index]
    const endLine = Math.min(
      sourceLines.length,
      startLine + Math.max(1, rawSelectionLines.length) - 1
    )
    return { startLine, endLine }
  }
  const startLine = lineMap[index]
  const endLine = lineMap[Math.min(lineMap.length - 1, index + selected.length - 1)]
  return startLine && endLine ? { startLine, endLine } : null
}

/** Render a quote as a Markdown blockquote; empty lines stay inside the quote as a bare `>`. */
export function formatQuoteBlock(quote: string | QuoteDraft): string {
  const text = typeof quote === 'string' ? quote : quote.text
  const normalized = normalizeQuoteText(text)
  if (!normalized) return ''
  const header = typeof quote === 'string' ? null : formatQuoteSource(quote.source)
  const lines = normalized
    .split('\n')
    .map((line) => (line.trim().length === 0 ? '>' : `> ${line}`))
  if (header) lines.unshift(`> ${header}`)
  return lines.join('\n')
}

/**
 * Compose the content that is persisted and sent: the quote block first, then the user's own
 * question, separated by one blank line. An empty quote returns the trimmed body unchanged.
 */
export function composeQuotedMessage(
  body: string,
  quote?: string | QuoteDraft | null
): string {
  const trimmedBody = body.trim()
  if (!quote) return trimmedBody
  const block = formatQuoteBlock(quote)
  if (!block) return trimmedBody
  return trimmedBody ? `${block}\n\n${trimmedBody}` : block
}

export interface ParsedQuotedContent {
  /** Quote carried by this message (text + optional file source); null when there is no quote */
  quote: QuoteDraft | null
  /** The question the user typed (content without the quote block) */
  body: string
}

/** Parse the optional `[source: …]` header of a file quote; null for ordinary quote lines. */
function parseSourceHeader(line: string): QuoteSource | null {
  const match = SOURCE_LINE.exec(line)
  if (!match) return null
  const path = match[1].trim()
  if (!path) return null
  const startLine = match[2] ? Number(match[2]) : undefined
  const endLine = match[3] ? Number(match[3]) : startLine
  return { kind: 'file', path, startLine, endLine }
}

/**
 * Split a stored user message back into its quote and its body.
 *
 * Only the canonical shape written by `composeQuotedMessage` is recognized: every leading line is
 * `>` or `> …`, and the block ends at the end of the content or after exactly one blank line. A
 * body that merely starts with `>` and continues directly on the next line (no separator) is left
 * untouched, so ordinary typed text is not reinterpreted as a quote. The optional first
 * `[source: path:start-end]` line becomes structured source metadata (never part of the quote text).
 */
export function splitQuotedMessage(content: string): ParsedQuotedContent {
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
  const source = quoteLines.length > 0 ? parseSourceHeader(quoteLines[0]) : null
  if (source) quoteLines.shift()
  const text = quoteLines.join('\n').trim()
  if (!text) return { quote: null, body: normalized }
  return { quote: { text, source }, body: lines.slice(index).join('\n').trim() }
}

export interface QuotedContentParts {
  /** Selected text carried by this message; null when the content has no leading quote block */
  quote: string | null
  /** The question the user typed (content without the quote block) */
  body: string
}

/**
 * Convenience wrapper for callers that only need the quote text (the source metadata is available
 * through `splitQuotedMessage`). Kept so existing message parsing keeps its documented shape.
 */
export function splitQuotedContent(content: string): QuotedContentParts {
  const { quote, body } = splitQuotedMessage(content)
  return { quote: quote?.text ?? null, body }
}

/**
 * Source for a conversation title: the typed body when there is one, otherwise the quoted text
 * (a quote-only message must not be titled with raw `>` markers).
 */
export function messageTitleText(content: string): string {
  const { quote, body } = splitQuotedMessage(content)
  return (body || quote?.text || content).replace(/\s+/g, ' ').trim()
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
  /** Square size (legacy callers); prefer width/height for a pill */
  size?: number
  width?: number
  height?: number
  /** Space between the selection and the button */
  gap?: number
  /** Minimum space between the button and the bounds edge */
  edge?: number
}): QuoteButtonPosition {
  const { anchor, bounds } = input
  const width = input.width ?? input.size ?? 30
  const height = input.height ?? input.size ?? 30
  const gap = input.gap ?? 6
  const edge = input.edge ?? 4
  const minLeft = bounds.left + edge
  const maxLeft = Math.max(minLeft, bounds.right - width - edge)
  const left = Math.min(Math.max(anchor.left, minLeft), maxLeft)
  const minTop = bounds.top + edge
  const maxTop = Math.max(minTop, bounds.bottom - height - edge)
  const above = anchor.top - gap - height
  const below = anchor.bottom + gap
  const top = above >= minTop ? above : Math.min(Math.max(below, minTop), maxTop)
  return { top, left }
}
