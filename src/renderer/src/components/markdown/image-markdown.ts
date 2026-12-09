/** Structural serializer state used by tiptap-markdown (prosemirror-markdown). */
export interface ImageMarkdownState {
  write: (text: string) => void
  esc: (text: string) => string
  closeBlock: (node: unknown) => void
}

export interface ImageMarkdownNode {
  attrs: Record<string, unknown>
}

function escapeHtmlAttribute(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

function escapeHtmlText(value: unknown): string {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Serialize an image node to Markdown.
 *
 * Unsized images use the standard `![alt](src "title")` syntax (including parenthesis escaping,
 * matching prosemirror-markdown). Sized or captioned images have no Markdown syntax, so they use
 * `<img …>` / `<figure><figcaption>` HTML; the editor's HTML-enabled parser reads them back and
 * preserves both. Keeping this pure makes the escaping rules unit-testable.
 */
export function serializeImageMarkdown(state: ImageMarkdownState, node: ImageMarkdownNode): void {
  const src = String(node.attrs.src ?? '')
  const alt = String(node.attrs.alt ?? '')
  const title = node.attrs.title ? String(node.attrs.title) : ''
  const caption = node.attrs.caption ? String(node.attrs.caption) : ''
  const align = node.attrs.align ? String(node.attrs.align) : ''

  if (caption || node.attrs.width || node.attrs.height || align) {
    const attr = (name: string, value: unknown): string =>
      value == null || value === '' ? '' : ` ${name}="${escapeHtmlAttribute(value)}"`
    const image =
      `<img src="${escapeHtmlAttribute(src)}" alt="${escapeHtmlAttribute(alt)}"` +
      (title ? ` title="${escapeHtmlAttribute(title)}"` : '') +
      attr('width', node.attrs.width) +
      attr('height', node.attrs.height) +
      attr('data-align', align) +
      '>'
    if (caption) {
      state.write(
        `<figure${attr('data-align', align)}>${image}<figcaption>${escapeHtmlText(caption)}</figcaption></figure>`
      )
    } else {
      state.write(image)
    }
  } else {
    const titlePart = title ? ` "${title.replace(/"/g, '\\"')}"` : ''
    const markdownSrc = src.replace(/[()]/g, '\\$&')
    state.write(`![${state.esc(alt)}](${markdownSrc}${titlePart})`)
  }
  state.closeBlock(node)
}
