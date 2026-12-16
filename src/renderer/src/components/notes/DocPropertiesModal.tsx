import React, { useCallback, useEffect, useState } from 'react'
import { Modal, Input, Typography } from '@renderer/ui'
import { getTagsArray } from '@renderer/utils/document'
import { useTranslation } from '@renderer/i18n'
import CoverUploader, { COVER_ASPECT } from './CoverUploader'
import TagsField from './TagsField'

const { Text } = Typography

export interface DocPropertiesModalProps {
  open: boolean
  /** Current document metadata */
  doc: { title: string; summary: string | null; tags: string | null; image: string | null } | null
  onClose: () => void
  /** Save callback (metadata only: tags/summary/cover) */
  onSave: (data: { image: string | null; summary: string | null; tags: string[] }) => Promise<void>
}

/**
 * Small document-properties dialog (tags / summary / cover).
 * Replaces the former large dialog that contained the editor — body editing is fully inline now.
 */
const DocPropertiesModal: React.FC<DocPropertiesModalProps> = ({ open, doc, onClose, onSave }) => {
  const { t } = useTranslation()
  const [editTags, setEditTags] = useState<string[]>([])
  const [editImage, setEditImage] = useState<string | null>(null)
  const [editSummary, setEditSummary] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open && doc) {
      setEditTags(getTagsArray(doc.tags))
      setEditImage(doc.image)
      setEditSummary(doc.summary ?? '')
    }
  }, [open, doc])

  const handleSave = useCallback(async (): Promise<void> => {
    setSaving(true)
    try {
      await onSave({
        image: editImage,
        summary: editSummary || null,
        tags: editTags
      })
      onClose()
    } finally {
      setSaving(false)
    }
  }, [onSave, onClose, editImage, editSummary, editTags])

  return (
    <Modal
      title={
        doc?.title ? t('notes.props.titleWithDoc', { name: doc.title }) : t('notes.props.title')
      }
      open={open}
      onCancel={onClose}
      onOk={handleSave}
      okText={t('common.action.save')}
      cancelText={t('common.action.cancel')}
      confirmLoading={saving}
      width={460}
      centered
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <TagsField value={editTags} onChange={setEditTags} />
        <CoverUploader value={editImage} onChange={setEditImage} aspect={COVER_ASPECT} />
        <div>
          <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
            {t('notes.field.summary')}
          </Text>
          <Input.TextArea
            placeholder={t('notes.props.summaryPlaceholder')}
            value={editSummary}
            onChange={(e) => setEditSummary(e.target.value)}
            maxLength={500}
            autoSize={{ minRows: 3, maxRows: 6 }}
          />
        </div>
      </div>
    </Modal>
  )
}

export default DocPropertiesModal
