import { mergeAttributes } from '@tiptap/core'
import TiptapImage from '@tiptap/extension-image'
import { serializeImageMarkdown } from './image-markdown.ts'

/**
 * Image extension with optional width/height and a caption.
 *
 * The defaults cover `src`/`alt`/`title`; width, height and caption are stored on the atom node and
 * rendered as HTML (`<img width>` / `<figure><figcaption>`). See `image-markdown.ts` for the
 * Markdown serializer, which uses the same two HTML forms.
 */
export const MarkdownImage = TiptapImage.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('width'),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.width ? { width: attributes.width } : {}
      },
      height: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('height'),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.height ? { height: attributes.height } : {}
      },
      caption: {
        default: null,
        // The figure rule below reads the figcaption; a bare <img> has no caption.
        parseHTML: () => null,
        renderHTML: () => ({})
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
    return [
      {
        tag: 'figure',
        getAttrs: (element: HTMLElement | string) => {
          if (typeof element === 'string') return false
          const image = element.querySelector('img')
          if (!image) return false
          return {
            src: image.getAttribute('src'),
            alt: image.getAttribute('alt'),
            title: image.getAttribute('title'),
            width: image.getAttribute('width'),
            height: image.getAttribute('height'),
            caption: element.querySelector('figcaption')?.textContent?.trim() ?? null,
            align: element.getAttribute('data-align') ?? image.getAttribute('data-align')
          }
        }
      },
      ...(this.parent?.() ?? [])
    ]
  },

  renderHTML({ HTMLAttributes, node }) {
    const image: [string, Record<string, unknown>] = [
      'img',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)
    ]
    const caption = node.attrs.caption ? String(node.attrs.caption) : ''
    if (!caption) return image
    const align = node.attrs.align ? String(node.attrs.align) : ''
    const figureAttrs = align
      ? {
          'data-align': align,
          style:
            align === 'center'
              ? 'text-align:center'
              : align === 'right'
                ? 'text-align:right'
                : 'text-align:left'
        }
      : {}
    return ['figure', figureAttrs, image, ['figcaption', {}, caption]]
  },

  addStorage() {
    return {
      markdown: {
        serialize: serializeImageMarkdown
      }
    }
  }
})
