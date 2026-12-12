import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { fileRefText } from './file-ref'
import { formatQuoteBlock, type QuoteDraft, type QuoteSource } from './quote'

/** One send payload: the final message content plus the draft text the composer showed. */
export interface ComposerSendPayload {
  /** Full message content (quotes expanded in place, `@` mentions) */
  content: string
  /** Composer draft text without quote chips (`@` mentions kept) — used to clear the input safely */
  draftText: string
}

/**
 * Final content of the composer, in **document order**.
 *
 * The composer keeps quotes as inline atoms (like file chips), but the sent message and the model
 * prompt need their text. This walks the editor document and expands each atom in place:
 * - text nodes → their text (hard breaks become newlines, so Shift+Enter formatting survives);
 * - file chips → their `@<path>` mention form;
 * - quote chips → the same Markdown blockquote that used to be prepended, but **at the position
 *   where the user inserted it**.
 *
 * Sections are joined with a blank line, which is the canonical separator `splitMessageSections`
 * recognizes. This is why an interleaved draft ("text [quote] text [quote] text") round-trips to
 * the same order instead of hoisting every quote to the top.
 */
export function composeEditorContent(doc: ProseMirrorNode): string {
  const sections: string[] = []
  let text = ''
  let hasParagraph = false

  const flushText = (): void => {
    const trimmed = text.trim()
    if (trimmed) sections.push(trimmed)
    text = ''
  }

  const appendQuote = (node: ProseMirrorNode): void => {
    const kind = node.attrs.kind
    const path = typeof node.attrs.path === 'string' ? node.attrs.path : ''
    const source: QuoteSource | null =
      kind === 'file' && path
        ? {
            kind: 'file',
            path,
            startLine: typeof node.attrs.startLine === 'number' ? node.attrs.startLine : undefined,
            endLine: typeof node.attrs.endLine === 'number' ? node.attrs.endLine : undefined
          }
        : null
    const quote: QuoteDraft = { text: String(node.attrs.text ?? ''), source }
    const block = formatQuoteBlock(quote)
    if (!block) return
    flushText()
    sections.push(block)
  }

  doc.forEach((block) => {
    if (block.type.name !== 'paragraph') return
    if (hasParagraph) flushText()
    hasParagraph = true
    block.forEach((node) => {
      if (node.isText) {
        text += node.text ?? ''
        return
      }
      switch (node.type.name) {
        case 'hardBreak':
          text += '\n'
          break
        case 'fileRef':
          text += fileRefText(
            typeof node.attrs.path === 'string' ? node.attrs.path : '',
            node.attrs.isDirectory === true ? true : null
          )
          break
        case 'quoteRef':
          appendQuote(node)
          break
        default:
          break
      }
    })
  })
  flushText()
  return sections.join('\n\n')
}
