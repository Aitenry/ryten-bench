import React from 'react'
import { Node } from '@tiptap/core'
import { ReactNodeViewRenderer, NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { RiDoubleQuotesL } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { formatQuoteLineRange } from '../../utils/harness/quote'

/**
 * Quote chip inside the composer (an inline ProseMirror atom, like `fileRef`).
 *
 * User (2026-12-10): "the quoted content should be a tag inside the input, like files and folders,
 * not a strip above it." The quote itself is **not** part of the editor text: its text is carried
 * by the page (`QuoteItem`) and composed into the message at send time (`utils/harness/quote`), so
 * the user edits the question independently and never sees `>` markers. This node is the visual
 * chip; `renderText` returns an empty string deliberately, keeping `editor.getText()` as the typed
 * draft only.
 *
 * Attributes mirror the parts the chip and the sent message need:
 * - `quoteId`: transient identity used to reconcile the chip with the page's pending quote;
 * - `text`: selected content (also shown in the tooltip / sent as the blockquote body);
 * - `kind` / `path` / `startLine` / `endLine`: optional file source (address + line range) sent to
 *   the model on the quote block's first line.
 */
const QuoteRef = Node.create({
  name: 'quoteRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      quoteId: { default: null },
      text: { default: '' },
      kind: { default: 'message' },
      path: { default: null },
      startLine: { default: null },
      endLine: { default: null }
    }
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-quote-ref]',
        getAttrs: (dom: HTMLElement) => ({
          quoteId: dom.getAttribute('data-quote-id'),
          text: dom.getAttribute('data-quote-text') ?? '',
          kind: dom.getAttribute('data-quote-kind') ?? 'message',
          path: dom.getAttribute('data-quote-path'),
          startLine: dom.getAttribute('data-quote-start')
            ? Number(dom.getAttribute('data-quote-start'))
            : null,
          endLine: dom.getAttribute('data-quote-end')
            ? Number(dom.getAttribute('data-quote-end'))
            : null
        })
      }
    ]
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      {
        'data-quote-ref': '',
        'data-quote-id': HTMLAttributes.quoteId ?? '',
        'data-quote-text': HTMLAttributes.text ?? '',
        'data-quote-kind': HTMLAttributes.kind ?? 'message',
        'data-quote-path': HTMLAttributes.path ?? '',
        'data-quote-start': HTMLAttributes.startLine ?? '',
        'data-quote-end': HTMLAttributes.endLine ?? ''
      }
    ]
  },

  /** Keep the typed draft clean: the page composes the quote at send time. */
  renderText() {
    return ''
  },

  addNodeView() {
    return ReactNodeViewRenderer(QuoteRefView)
  }
})

const QuoteRefView: React.FC<NodeViewProps> = ({ node, deleteNode, editor }) => {
  const { t } = useTranslation()
  const text: string = node.attrs.text ?? ''
  const kind: string = node.attrs.kind ?? 'message'
  const path: string = node.attrs.path ?? ''
  const startLine: number | null = node.attrs.startLine ?? null
  const endLine: number | null = node.attrs.endLine ?? null
  const fileName = path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop()
  const range = formatQuoteLineRange(startLine, endLine)
  const snippet = text.replace(/\s+/g, ' ').trim()
  const label =
    kind === 'file' && fileName
      ? fileName
      : snippet.slice(0, 18) || t('harness.input.quoteTagMessage')
  const title =
    kind === 'file' && path
      ? `${path}${range ? ` · ${range}` : ''}\n${snippet.slice(0, 300)}`
      : snippet.slice(0, 300)

  return (
    <NodeViewWrapper
      as="span"
      className="file-ref-chip quote-ref-chip"
      data-quote-ref-chip
      data-quote-source={kind}
      data-path={path || undefined}
      data-quote-range={range || undefined}
      title={title}
      aria-label={t('harness.input.quoteTagAria', { label })}
      // Tiptap's NodeViewWrapper injects `white-space: normal`; keep the chip on one line like the
      // file reference chip
      style={{ whiteSpace: 'nowrap' }}
    >
      <span className="file-ref-icon">
        <RiDoubleQuotesL size={11} />
      </span>
      <span className="file-ref-label">{label}</span>
      {range ? <span className="quote-ref-range">{range}</span> : null}
      <span
        className="file-ref-close"
        role="button"
        aria-label={t('harness.input.quoteRemove')}
        title={t('harness.input.quoteRemove')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          deleteNode()
          editor.commands.focus()
        }}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M12 10.586L17.95 4.636L19.364 6.05L13.414 12L19.364 17.95L17.95 19.364L12 13.414L6.05 19.364L4.636 17.95L10.586 12L4.636 6.05L6.05 4.636L12 10.586Z" />
        </svg>
      </span>
    </NodeViewWrapper>
  )
}

export default QuoteRef
