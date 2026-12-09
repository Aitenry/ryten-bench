/** Structural serializer state used by tiptap-markdown (prosemirror-markdown). */
export interface MediaMarkdownState {
  write: (text: string) => void
  closeBlock: (node: unknown) => void
}

export interface MediaMarkdownNode {
  attrs: Record<string, unknown>
}

export type MediaKind = 'video' | 'audio' | 'embed'

function escapeAttribute(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Serialize a video/audio/iframe media block to Markdown.
 *
 * Markdown has no native media syntax, so every form is HTML; `data-align` carries the alignment
 * added by the editor and is parsed back by the Media extension.
 */
export function serializeMediaMarkdown(state: MediaMarkdownState, node: MediaMarkdownNode): void {
  const kind = (node.attrs.mediaType as MediaKind) ?? 'video'
  const src = escapeAttribute(node.attrs.src)
  const title = node.attrs.title ? ` title="${escapeAttribute(node.attrs.title)}"` : ''
  const align = node.attrs.align ? ` data-align="${escapeAttribute(node.attrs.align)}"` : ''
  if (kind === 'audio') {
    state.write(`<audio controls src="${src}"${align}${title}></audio>`)
  } else if (kind === 'embed') {
    state.write(
      `<iframe src="${src}"${align}${title} allowfullscreen sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"></iframe>`
    )
  } else {
    const poster = node.attrs.poster ? ` poster="${escapeAttribute(node.attrs.poster)}"` : ''
    const width = node.attrs.width ? ` width="${escapeAttribute(node.attrs.width)}"` : ''
    const height = node.attrs.height ? ` height="${escapeAttribute(node.attrs.height)}"` : ''
    state.write(`<video controls src="${src}"${poster}${width}${height}${align}${title}></video>`)
  }
  state.closeBlock(node)
}
