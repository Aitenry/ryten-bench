import React from 'react'

interface FileRefIconProps {
  /** Folder or file glyph */
  isDirectory: boolean
  /** Glyph size in px (composer chips use 11, message chips 11 too) */
  size?: number
}

/**
 * File / folder glyph shared by the composer's file-reference chip and the same chip rendered in
 * a sent user message. One drawing keeps the two surfaces visually identical.
 */
const FileRefIcon: React.FC<FileRefIconProps> = ({ isDirectory, size = 11 }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    {isDirectory ? (
      <path d="M12.414 5H21C21.5523 5 22 5.44772 22 6V20C22 20.5523 21.5523 21 21 21H3C2.44772 21 2 20.5523 2 20V4C2 3.44772 2.44772 3 3 3H10.414L12.414 5Z" />
    ) : (
      <path d="M3 8L9.00319 2H19.9978C20.5513 2 21 2.45531 21 2.99078V21.0092C21 21.556 20.5551 22 20.0066 22H3.9934C3.44476 22 3 21.5501 3 20.9932V8ZM10 4V9H5V20H19V4H10Z" />
    )}
  </svg>
)

export default FileRefIcon
