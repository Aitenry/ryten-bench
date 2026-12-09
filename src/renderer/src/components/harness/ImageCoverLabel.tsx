import React from 'react'

/**
 * Text layer for the hover cover of an antd `<Image>` thumbnail.
 *
 * antd paints the cover over the thumbnail (`position: absolute; inset: 0`) but never clips its
 * content. A long file name therefore overflowed the 64px tile into the neighbouring thumbnails,
 * and because the overflowed text still belonged to the hovered image's box tree, it kept that
 * image's `:hover` alive and became the click target for the neighbour: with two draft images,
 * hovering the second one made the first one unclickable (reported 2026-12-09).
 *
 * Keep the label inside the tile and out of hit testing; the full name stays reachable through the
 * thumbnail's `title` attribute.
 */
export const ImageCoverLabel: React.FC<{ text: string }> = ({ text }) => (
  <span
    aria-hidden="true"
    style={{
      display: 'block',
      boxSizing: 'border-box',
      maxWidth: '100%',
      minWidth: 0,
      padding: '0 4px',
      overflow: 'hidden',
      fontSize: 12,
      lineHeight: 1.4,
      textAlign: 'center',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      // Never let the label intercept a click aimed at a neighbouring thumbnail, even if a future
      // antd version changes how the cover clips its content.
      pointerEvents: 'none'
    }}
  >
    {text}
  </span>
)
