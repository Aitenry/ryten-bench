import React from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import {
  RiAlignCenter,
  RiAlignLeft,
  RiAlignRight,
  RiCloseLine,
  RiExternalLinkLine,
  RiMusic2Line,
  RiVideoLine,
  RiCodeBoxLine
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { serializeMediaMarkdown, type MediaKind } from './media-markdown.ts'

/**
 * Block media node for the WYSIWYG Markdown editor.
 *
 * Markdown has no native video/audio syntax, so the node serializes to the corresponding HTML
 * element (`<video controls src>`, `<audio controls src>`, `<iframe src>`). The Markdown extension
 * parses HTML back into the same node, which keeps the round trip lossless.
 */

export type { MediaKind }

function mediaIcon(kind: MediaKind): React.ReactNode {
  if (kind === 'audio') return <RiMusic2Line size={14} />
  if (kind === 'embed') return <RiCodeBoxLine size={14} />
  return <RiVideoLine size={14} />
}

const MediaNodeView: React.FC<NodeViewProps> = ({
  node,
  selected,
  deleteNode,
  editor,
  updateAttributes
}) => {
  const { t } = useTranslation()
  const kind = (node.attrs.mediaType as MediaKind) ?? 'video'
  const src = String(node.attrs.src ?? '')
  const title = String(node.attrs.title ?? '')
  const poster = String(node.attrs.poster ?? '')
  const width = node.attrs.width ? String(node.attrs.width) : undefined
  const height = node.attrs.height ? String(node.attrs.height) : undefined
  const align = node.attrs.align ? String(node.attrs.align) : null
  const alignButton = (
    value: 'left' | 'center' | 'right',
    icon: React.ReactNode,
    label: string
  ): React.ReactNode => (
    <button
      type="button"
      className={`tiptap-media-btn${(align ?? 'left') === value ? ' is-active' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={(align ?? 'left') === value}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => updateAttributes({ align: value === 'left' ? null : value })}
    >
      {icon}
    </button>
  )

  return (
    <NodeViewWrapper
      className={`tiptap-media${selected ? ' is-selected' : ''}`}
      data-media-type={kind}
      data-align={align ?? undefined}
      contentEditable={false}
    >
      <div className="tiptap-media-bar">
        <span className="tiptap-media-kind">
          {mediaIcon(kind)}
          {t(`markdown.media.${kind}`)}
        </span>
        {title && <span className="tiptap-media-title">{title}</span>}
        <span className="tiptap-media-actions">
          {editor.isEditable && (
            <>
              {alignButton('left', <RiAlignLeft size={13} />, t('markdown.image.alignLeft'))}
              {alignButton('center', <RiAlignCenter size={13} />, t('markdown.image.alignCenter'))}
              {alignButton('right', <RiAlignRight size={13} />, t('markdown.image.alignRight'))}
            </>
          )}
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
      <div
        className="tiptap-media-frame"
        style={{
          alignItems: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start'
        }}
      >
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
      },
      align: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('data-align'),
        renderHTML: (attributes: Record<string, unknown>) => {
          const align = attributes.align
          if (!align) return {}
          return {
            'data-align': align,
            style:
              align === 'center'
                ? 'display:block;margin-left:auto;margin-right:auto'
                : align === 'right'
                  ? 'display:block;margin-left:auto'
                  : 'display:block'
          }
        }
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
        serialize: serializeMediaMarkdown
      }
    }
  }
})

export default Media
