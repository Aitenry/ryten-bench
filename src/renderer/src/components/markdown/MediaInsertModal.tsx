import React, { useEffect, useRef, useState } from 'react'
import { App, Button, Input, Modal, Segmented, Space, Typography } from '@renderer/ui'
import { RiUpload2Line } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'

export type MediaInsertKind = 'image' | 'video' | 'audio' | 'embed'

export interface MediaInsertPayload {
  kind: MediaInsertKind
  /** Remote URL, or undefined when a local file is supplied. */
  src?: string
  file?: File
  title?: string
  poster?: string
}

interface MediaInsertModalProps {
  open: boolean
  kind: MediaInsertKind
  onCancel: () => void
  onInsert: (payload: MediaInsertPayload) => void
}

const ACCEPT: Record<MediaInsertKind, string> = {
  image: 'image/*',
  video: 'video/*',
  audio: 'audio/*',
  embed: ''
}

const MAX_FILE_BYTES = 25 * 1024 * 1024

const MediaInsertModal: React.FC<MediaInsertModalProps> = ({ open, kind, onCancel, onInsert }) => {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const [mode, setMode] = useState<'url' | 'upload'>('url')
  const [src, setSrc] = useState('')
  const [title, setTitle] = useState('')
  const [poster, setPoster] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setMode('url')
    setSrc('')
    setTitle('')
    setPoster('')
    setFile(null)
  }, [open, kind])

  const accept = ACCEPT[kind]
  const canSubmit = mode === 'url' ? src.trim().length > 0 : file != null

  const handleFile = (selected: File | null): void => {
    if (!selected) {
      setFile(null)
      return
    }
    if (selected.size > MAX_FILE_BYTES) {
      message.warning(t('markdown.media.fileTooLarge', { limit: 25 }))
      setFile(null)
      return
    }
    setFile(selected)
    if (!title) setTitle(selected.name.replace(/\.[^.]+$/, ''))
  }

  const handleOk = (): void => {
    if (!canSubmit) return
    const payload: MediaInsertPayload = {
      kind,
      title: title.trim() || undefined,
      poster: kind === 'video' ? poster.trim() || undefined : undefined
    }
    if (mode === 'url') payload.src = src.trim()
    else if (file) payload.file = file
    onInsert(payload)
    onCancel()
  }

  return (
    <Modal
      open={open}
      title={t(`markdown.media.insert.${kind}`)}
      onCancel={onCancel}
      onOk={handleOk}
      okText={t('markdown.media.insertConfirm')}
      cancelText={t('common.action.cancel')}
      okButtonProps={{ disabled: !canSubmit }}
      destroyOnHidden
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        {kind !== 'embed' && (
          <Segmented
            block
            value={mode}
            onChange={(value) => setMode(value as 'url' | 'upload')}
            options={[
              { label: t('markdown.media.fromUrl'), value: 'url' },
              { label: t('markdown.media.fromFile'), value: 'upload' }
            ]}
          />
        )}

        {mode === 'url' || kind === 'embed' ? (
          <Input
            autoFocus
            value={src}
            onChange={(event) => setSrc(event.target.value)}
            placeholder={t(`markdown.media.urlPlaceholder.${kind}`)}
            onPressEnter={handleOk}
          />
        ) : (
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept={accept}
              style={{ display: 'none' }}
              onChange={(event) => handleFile(event.target.files?.[0] ?? null)}
            />
            <Button
              icon={<RiUpload2Line size={14} />}
              onClick={() => fileInputRef.current?.click()}
            >
              {t('markdown.media.chooseFile')}
            </Button>
            {file && (
              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                {file.name} ({Math.round(file.size / 1024)} KB)
              </Typography.Text>
            )}
          </div>
        )}

        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t('markdown.media.titlePlaceholder')}
          maxLength={200}
        />
        {kind === 'video' && (
          <Input
            value={poster}
            onChange={(event) => setPoster(event.target.value)}
            placeholder={t('markdown.media.posterPlaceholder')}
          />
        )}
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('markdown.media.hint')}
        </Typography.Text>
      </Space>
    </Modal>
  )
}

export default MediaInsertModal
