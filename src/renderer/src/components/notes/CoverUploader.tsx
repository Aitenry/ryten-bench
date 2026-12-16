import React, { useCallback, useState } from 'react'
import { Typography } from '@renderer/ui'
import { RiImageAddLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import { COVER_ASPECT } from '../../../../shared/cover'
import ImageCropDialog from './ImageCropDialog'

const { Text } = Typography

/** Cover frame aspect ratio shared by the uploader placeholder, crop dialog and card covers. */
export { COVER_ASPECT }

interface CoverUploaderProps {
  value: string | null
  onChange: (value: string | null) => void
  aspect?: number
}

/**
 * Full-width fixed-ratio cover picker shared by document and todo properties dialogs.
 * Clicking selects an image and opens the crop dialog; a filled cover reveals hover actions.
 */
const CoverUploader: React.FC<CoverUploaderProps> = ({ value, onChange, aspect = COVER_ASPECT }) => {
  const { t } = useTranslation()
  const [cropSource, setCropSource] = useState<string | null>(null)

  const handleSelectImage = useCallback(async (): Promise<void> => {
    try {
      const result = await window.api.file.selectImageFile(true)
      if (result?.isImage && result.dataUrl) {
        setCropSource(result.dataUrl)
      }
    } catch (error) {
      console.error('Failed to select image:', error)
    }
  }, [])

  return (
    <div>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
        {t('notes.field.cover')}
      </Text>
      <div
        className={`notes-cover-uploader${value ? ' notes-cover-uploader--filled' : ''}`}
        style={{ aspectRatio: String(aspect) }}
        role="button"
        tabIndex={0}
        aria-label={value ? t('notes.field.changeImage') : t('notes.field.uploadImage')}
        onClick={() => void handleSelectImage()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            void handleSelectImage()
          }
        }}
      >
        {value ? (
          <>
            <img src={value} alt={t('notes.field.coverAlt')} draggable={false} />
            <div
              className="notes-cover-uploader__actions"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="notes-cover-uploader__action"
                onClick={() => void handleSelectImage()}
              >
                {t('notes.field.changeImage')}
              </button>
              <button
                type="button"
                className="notes-cover-uploader__action notes-cover-uploader__action--danger"
                onClick={() => onChange(null)}
              >
                {t('notes.field.removeImage')}
              </button>
            </div>
          </>
        ) : (
          <div className="notes-cover-uploader__placeholder">
            <RiImageAddLine size={24} />
            <span className="notes-cover-uploader__title">{t('notes.field.uploadImage')}</span>
            <span className="notes-cover-uploader__hint">{t('notes.field.coverUploadHint')}</span>
          </div>
        )}
      </div>
      <ImageCropDialog
        open={cropSource !== null}
        src={cropSource}
        aspect={aspect}
        onCancel={() => setCropSource(null)}
        onConfirm={(dataUrl) => {
          onChange(dataUrl)
          setCropSource(null)
        }}
      />
    </div>
  )
}

export default CoverUploader
