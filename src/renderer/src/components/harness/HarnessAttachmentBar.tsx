import React from 'react'
import { Image } from '@renderer/ui'
import { RiCloseLine } from '@remixicon/react'
import { ImageCoverLabel } from './ImageCoverLabel'
import type { Attachment } from '../../types/harness/types'

interface HarnessAttachmentBarProps {
  /** Pending attachments of the composer (owned by the page, mirrored here as explicit props) */
  attachments: Attachment[]
  /** Composer setter: the bar reports the list without the removed item */
  onAttachmentsChange: (attachments: Attachment[]) => void
  /** Dark theme flag (the file chip palette uses two literal palettes, not theme tokens) */
  isDarkMode: boolean
  /** Border tone of an image thumbnail (the input card's secondary border token) */
  colorBorderSecondary: string
}

/**
 * Thumbnail strip of the composer's pending attachments, rendered above the input row.
 *
 * Images are antd `<Image>` chips so a click opens the shared preview (wheel zoom + drag) instead
 * of doing nothing; every chip has a remove button that delists the attachment without opening the
 * preview. The composer keeps the attachment list and the upload / paste paths — this component
 * only renders the list and reports a removal.
 */
const HarnessAttachmentBar: React.FC<HarnessAttachmentBarProps> = ({
  attachments,
  onAttachmentsChange,
  isDarkMode,
  colorBorderSecondary
}) => {
  const removeAttachment = (index: number): void => {
    onAttachmentsChange(attachments.filter((_, i) => i !== index))
  }

  return (
    <div className="flex gap-2 px-4 pb-3 flex-wrap">
      {attachments.map((att, idx) =>
        att.isImage ? (
          <div key={idx} className="relative group">
            {/*
              Pasted / picked image: an antd `<Image>`, so clicking the chip opens the same
              preview component as the chat images (wheel zoom + drag) instead of doing
              nothing (user 2026-12-01: "clicking an image pasted into the input shows no preview"). The remove
              button stays a sibling: hovering the chip shows it, clicking it delists the
              attachment without opening the preview.
            */}
            <Image
              src={att.dataUrl}
              alt={att.fileName || `upload-${idx}`}
              // The cover clamps the name to the 64px tile, so the full name needs another
              // surface; the native title is the same fallback the file chips use.
              title={att.fileName || undefined}
              width={64}
              height={64}
              style={{
                width: 64,
                height: 64,
                objectFit: 'cover',
                borderRadius: 8,
                border: `1px solid ${colorBorderSecondary}`
              }}
              preview={{
                src: att.dataUrl,
                cover: <ImageCoverLabel text={att.fileName} />
              }}
            />
            <button
              onClick={() => removeAttachment(idx)}
              className="absolute -top-2 -right-2 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            >
              <RiCloseLine size={12} />
            </button>
          </div>
        ) : (
          <div
            key={idx}
            className="relative group flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg"
            style={{
              background: isDarkMode ? '#2a2a2a' : '#f2f2f2',
              color: isDarkMode ? '#e0e0e0' : '#3d3d3d',
              border: isDarkMode ? '1px solid #3a3a3a' : '1px solid #e0e0e0'
            }}
          >
            <span className="max-w-[120px] truncate">{att.fileName}</span>
            <button
              onClick={() => removeAttachment(idx)}
              className="ml-1 hover:text-red-500"
              style={{ color: isDarkMode ? '#a3a3a3' : '#737373' }}
            >
              <RiCloseLine size={14} />
            </button>
          </div>
        )
      )}
    </div>
  )
}

export default HarnessAttachmentBar
