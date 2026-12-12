import React, { useEffect, useState } from 'react'
import { Input, Modal } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'

interface ImageCaptionModalProps {
  open: boolean
  initialValue: string
  onCancel: () => void
  onSave: (caption: string | null) => void
}

/** Small dialog for editing the caption under an image. */
const ImageCaptionModal: React.FC<ImageCaptionModalProps> = ({
  open,
  initialValue,
  onCancel,
  onSave
}) => {
  const { t } = useTranslation()
  const [value, setValue] = useState(initialValue)

  useEffect(() => {
    if (open) setValue(initialValue)
  }, [open, initialValue])

  const handleOk = (): void => {
    const trimmed = value.trim()
    onSave(trimmed ? trimmed : null)
  }

  return (
    <Modal
      open={open}
      title={t('markdown.image.captionTitle')}
      onCancel={onCancel}
      onOk={handleOk}
      okText={t('common.action.save')}
      cancelText={t('common.action.cancel')}
      destroyOnHidden
    >
      <Input.TextArea
        autoFocus
        rows={3}
        value={value}
        maxLength={300}
        placeholder={t('markdown.image.captionPlaceholder')}
        onChange={(event) => setValue(event.target.value)}
      />
    </Modal>
  )
}

export default ImageCaptionModal
