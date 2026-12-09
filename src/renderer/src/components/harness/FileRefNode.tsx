import React from 'react'
import { Node, mergeAttributes } from '@tiptap/core'
import { ReactNodeViewRenderer, NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import FileRefIcon from './FileRefIcon'
import { fileRefText } from '../../utils/harness/file-ref'

/**
 * Inline file reference node (chip).
 *
 * Implemented as a ProseMirror atom node: non-editable, removable as a whole (when the cursor
 * sits next to it, backspace/delete removes the entire node), IME composition, paste, and undo
 * are all handled by the ProseMirror core, so no manual DOM management is needed.
 *
 * Rendered as a NodeView (React component); styling preserves the chip height contract of the
 * previous contentEditable approach: 13px font size + 2px padding + 1px border = 19px line
 * height. Colors use CSS variables (--file-chip-*) injected by the HarnessInput container per
 * theme.
 */
const FileRef = Node.create({
  name: 'fileRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      path: { default: null },
      label: { default: '' },
      /**
       * true = folder, false = file, null = unknown (legacy drag & drop). The `@` picker knows the
       * real kind; dropped paths fall back to the old name heuristic below.
       */
      isDirectory: { default: null }
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-file-ref]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-file-ref': '' })]
  },

  // Contributes its path text to editor.getText(), keeping it compatible with sent content
  renderText({ node }) {
    return fileRefText(node.attrs.path ?? '', node.attrs.isDirectory)
  },

  addNodeView() {
    return ReactNodeViewRenderer(FileRefView)
  }
})

const FileRefView: React.FC<NodeViewProps> = ({ node, deleteNode, editor }) => {
  const path: string = node.attrs.path ?? ''
  // Windows paths use `\`: split on both separators (a plain split('/') kept the whole absolute
  // path as the label, so the chip showed a truncated path instead of the file name).
  const baseName =
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() || path
  const label: string = node.attrs.label || baseName
  const isDir =
    node.attrs.isDirectory === true ||
    (node.attrs.isDirectory == null && !/\.[^./\\]+$/.test(baseName))

  return (
    <NodeViewWrapper
      as="span"
      className="file-ref-chip"
      data-path={path}
      title={path}
      // Tiptap's NodeViewWrapper always injects an inline `white-space: normal`, which outranks the
      // `.file-ref-chip` rule: a long CJK file name then wrapped inside the fixed 19px pill and the
      // extra line spilled out above and below it. `props.style` is merged after that default, so
      // this keeps the chip on one line and lets the label ellipsize.
      style={{ whiteSpace: 'nowrap' }}
    >
      <span className="file-ref-icon">
        <FileRefIcon isDirectory={isDir} />
      </span>
      <span className="file-ref-label">{label}</span>
      <span
        className="file-ref-close"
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

export default FileRef
