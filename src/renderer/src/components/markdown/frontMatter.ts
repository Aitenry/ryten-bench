import { Node, mergeAttributes } from '@tiptap/core'
import type MarkdownIt from 'markdown-it'
import { protectFrontMatter } from './frontMatterSource.ts'

/* ════════════════════════════════════════════════════════════
   YAML front-matter protection for the WYSIWYG Markdown editor.

   Markdown that starts with a `--- … ---` YAML block carries metadata consumed by other tools
   (static-site generators, Obsidian, …). The editor schema has no front-matter concept, so without
   protection markdown-it parses the block as a horizontal rule + setext heading and the first save
   destroys the metadata. This module protects the leading block the same way MDX is protected:
   before parsing it is swapped for `<pre data-front-matter-src>…</pre>` (passed through verbatim by
   markdown-it's HTML mode), a `frontMatter` node owns it in the schema, and serialization restores
   the raw block unchanged.
   ════════════════════════════════════════════════════════════ */

/**
 * markdown-it adapter: protect the front matter before markdown-it (or the MDX protection hook)
 * looks at the source. Registered after the MDX hook so it runs first on the raw source.
 */
export function setupFrontMatterParse(md: MarkdownIt): void {
  const marker = md as unknown as { __rytenFrontMatterProtected?: boolean }
  if (marker.__rytenFrontMatterProtected) return
  marker.__rytenFrontMatterProtected = true

  const render = md.render.bind(md)
  md.render = (src: string, env?: unknown) => render(protectFrontMatter(src), env)
}

/* ──────────── Node definition ──────────── */

/**
 * Raw YAML front-matter block (editable text, serialized verbatim).
 *
 * Modelled on the MDX block node: the raw source is the node's text content, so editing the WYSIWYG
 * document (or the raw-source toggle) and saving cannot lose or reshape the metadata.
 */
export const FrontMatter = Node.create({
  name: 'frontMatter',
  group: 'block',
  content: 'text*',
  code: true,
  defining: true,
  selectable: true,

  parseHTML() {
    return [{ tag: 'pre[data-front-matter-src]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['pre', mergeAttributes(HTMLAttributes, { 'data-front-matter-src': '' }), ['code', 0]]
  },

  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          state.write(node.textContent)
          state.closeBlock(node)
        }
      }
    }
  }
})
