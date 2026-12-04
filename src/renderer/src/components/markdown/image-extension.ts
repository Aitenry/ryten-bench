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
            caption: element.querySelector('figcaption')?.textContent?.trim() ?? null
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
    return ['figure', {}, image, ['figcaption', {}, caption]]
  },

  addStorage() {
    return {
      markdown: {
        serialize: serializeImageMarkdown
      }
    }
  }
})
