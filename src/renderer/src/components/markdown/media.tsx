import React from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import {
  RiCloseLine,
  RiExternalLinkLine,
  RiMusic2Line,
  RiVideoLine,
  RiCodeBoxLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'

/**
 * Block media node for the WYSIWYG Markdown editor.
 *
 * Markdown has no native video/audio syntax, so the node serializes to the corresponding HTML
 * element (`<video controls src>`, `<audio controls src>`, `<iframe src>`). The Markdown extension
 * parses HTML back into the same node, which keeps the round trip lossless.
 */

export type MediaKind = 'video' | 'audio' | 'embed'

function escapeAttribute(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function mediaIcon(kind: MediaKind): React.ReactNode {
  if (kind === 'audio') return <RiMusic2Line size={14} />
  if (kind === 'embed') return <RiCodeBoxLine size={14} />
  return <RiVideoLine size={14} />
}

const MediaNodeView: React.FC<NodeViewProps> = ({ node, selected, deleteNode, editor }) => {
  const { t } = useTranslation()
  const kind = (node.attrs.mediaType as MediaKind) ?? 'video'
  const src = String(node.attrs.src ?? '')
  const title = String(node.attrs.title ?? '')
  const poster = String(node.attrs.poster ?? '')
  const width = node.attrs.width ? String(node.attrs.width) : undefined
  const height = node.attrs.height ? String(node.attrs.height) : undefined

  return (
    <NodeViewWrapper
      className={`tiptap-media${selected ? ' is-selected' : ''}`}
      data-media-type={kind}
      contentEditable={false}
    >
      <div className="tiptap-media-bar">
        <span className="tiptap-media-kind">
          {mediaIcon(kind)}
          {t(`markdown.media.${kind}`)}
        </span>
        {title && <span className="tiptap-media-title">{title}</span>}
        <span className="tiptap-media-actions">
          <button
            type="button"
            className="tiptap-media-btn"
            title={t('markdown.media.open')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (src) window.open(src, '_blank', 'noopener,noreferrer')
            }}
          >
            <RiExternalLinkLine size={13} />
          </button>
          {editor.isEditable && (
            <button
              type="button"
              className="tiptap-media-btn"
              title={t('markdown.media.remove')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => deleteNode()}
            >
              <RiCloseLine size={14} />
            </button>
          )}
        </span>
      </div>
      <div className="tiptap-media-frame">
        {kind === 'video' && (
          <video
            src={src}
            poster={poster || undefined}
            controls
            preload="metadata"
            width={width}
            height={height}
          />
        )}
        {kind === 'audio' && <audio src={src} controls preload="metadata" />}
        {kind === 'embed' && (
          <iframe
            src={src}
            title={title || t('markdown.media.embed')}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
          />
        )}
      </div>
    </NodeViewWrapper>
  )
}

export const Media = Node.create({
  name: 'media',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('src')
      },
      mediaType: {
        default: 'video',
        parseHTML: (element: HTMLElement) => {
          const declared = element.getAttribute('data-media-type')
          if (declared === 'video' || declared === 'audio' || declared === 'embed') return declared
          const tag = element.tagName.toLowerCase()
          if (tag === 'audio') return 'audio'
          if (tag === 'iframe') return 'embed'
          return 'video'
        }
      },
      title: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('title')
      },
      poster: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('poster')
      },
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('width')
      },
      height: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('height')
      }
    }
  },

  parseHTML() {
    return [{ tag: 'video[src]' }, { tag: 'audio[src]' }, { tag: 'iframe[src]' }]
  },

  renderHTML({ HTMLAttributes, node }) {
    const kind = (node.attrs.mediaType as MediaKind) ?? 'video'
    if (kind === 'audio') {
      return ['audio', mergeAttributes(HTMLAttributes, { controls: '' })]
    }
    if (kind === 'embed') {
      return [
        'iframe',
        mergeAttributes(HTMLAttributes, {
          allowfullscreen: 'true',
          loading: 'lazy'
        })
      ]
    }
    return ['video', mergeAttributes(HTMLAttributes, { controls: '' })]
  },

  addNodeView() {
    return ReactNodeViewRenderer(MediaNodeView)
  },

  addStorage() {
    return {
      markdown: {
        serialize(
          state: { write: (text: string) => void; closeBlock: (node: unknown) => void },
          node: {
            attrs: Record<string, unknown>
          }
        ) {
          const kind = (node.attrs.mediaType as MediaKind) ?? 'video'
          const src = escapeAttribute(node.attrs.src)
          const title = node.attrs.title ? ` title="${escapeAttribute(node.attrs.title)}"` : ''
          if (kind === 'audio') {
            state.write(`<audio controls src="${src}"${title}></audio>`)
          } else if (kind === 'embed') {
            state.write(
              `<iframe src="${src}"${title} allowfullscreen sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"></iframe>`
            )
          } else {
            const poster = node.attrs.poster
              ? ` poster="${escapeAttribute(node.attrs.poster)}"`
              : ''
            const width = node.attrs.width ? ` width="${escapeAttribute(node.attrs.width)}"` : ''
            const height = node.attrs.height
              ? ` height="${escapeAttribute(node.attrs.height)}"`
              : ''
            state.write(`<video controls src="${src}"${poster}${width}${height}${title}></video>`)
          }
          state.closeBlock(node)
        }
      }
    }
  }
})

export default Media
