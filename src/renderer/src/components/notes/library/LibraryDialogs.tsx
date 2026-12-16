import React, { useEffect, useState } from 'react'
import { Button, Checkbox, Input, Modal, Space, Tooltip, Typography, theme } from '@renderer/ui'
import { RiBook2Line, RiCheckLine, RiDeleteBinLine, RiEditLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import type { LibraryRow } from '../../../../../shared/notes/types'
import TagsField from '../TagsField'
import CoverUploader from '../CoverUploader'

const { Text } = Typography

interface NewLibraryDialogProps {
  open: boolean
  onCancel: () => void
  onCreate: (name: string) => Promise<void> | void
}

export const NewLibraryDialog: React.FC<NewLibraryDialogProps> = ({ open, onCancel, onCreate }) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setName('')
      setSaving(false)
    }
  }, [open])

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    try {
      await onCreate(trimmed)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <RiBook2Line size={17} />
          {t('notes.library.newLibrary')}
        </span>
      }
      onCancel={onCancel}
      onOk={() => void submit()}
      okText={t('notes.library.createLibrary')}
      cancelText={t('common.action.cancel')}
      confirmLoading={saving}
      okButtonProps={{ disabled: !name.trim() }}
      width={440}
      destroyOnHidden
    >
      <Space direction="vertical" size={10} style={{ width: '100%' }}>
        <div style={{ fontSize: 12.5, color: token.colorTextSecondary, lineHeight: 1.6 }}>
          {t('notes.library.newLibraryDesc')}
        </div>
        <Text strong>{t('notes.library.libraryName')}</Text>
        <Input
          autoFocus
          maxLength={60}
          value={name}
          placeholder={t('notes.library.libraryNamePlaceholder')}
          onChange={(event) => setName(event.target.value)}
          onPressEnter={() => void submit()}
        />
      </Space>
    </Modal>
  )
}

interface ManageLibrariesDialogProps {
  open: boolean
  libraries: LibraryRow[]
  activeLibraryId: number | null
  onCancel: () => void
  onSelect: (libraryId: number) => void
  onDeleteLibrary: (library: LibraryRow) => void
  onRenameLibrary: (library: LibraryRow, name: string) => Promise<void> | void
}

export const ManageLibrariesDialog: React.FC<ManageLibrariesDialogProps> = ({
  open,
  libraries,
  activeLibraryId,
  onCancel,
  onSelect,
  onDeleteLibrary,
  onRenameLibrary
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editingName, setEditingName] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) {
      setEditingId(null)
      setEditingName('')
      setSaving(false)
    }
  }, [open])

  const submitRename = async (library: LibraryRow): Promise<void> => {
    const name = editingName.trim()
    if (!name || saving) return
    setSaving(true)
    try {
      await onRenameLibrary(library, name)
      setEditingId(null)
      setEditingName('')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={t('notes.library.manageLibraries')}
      onCancel={onCancel}
      width={480}
      footer={null}
    >
      <div style={{ fontSize: 12.5, color: token.colorTextSecondary, marginBottom: 12 }}>
        {t('notes.library.manageLibrariesDesc')}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 320, overflowY: 'auto' }}>
        {libraries.map((library) => {
          const isActive = library.id === activeLibraryId
          const editing = editingId === library.id
          return (
            <div
              key={library.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '8px 6px',
                borderRadius: 8,
                background: isActive ? token.colorFillTertiary : 'transparent'
              }}
            >
              {editing ? (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Input
                    autoFocus
                    size="small"
                    maxLength={60}
                    value={editingName}
                    onChange={(event) => setEditingName(event.target.value)}
                    onPressEnter={() => void submitRename(library)}
                  />
                  <Button
                    size="small"
                    type="primary"
                    loading={saving}
                    disabled={!editingName.trim()}
                    onClick={() => void submitRename(library)}
                  >
                    {t('common.action.save')}
                  </Button>
                  <Button
                    size="small"
                    type="text"
                    onClick={() => {
                      setEditingId(null)
                      setEditingName('')
                    }}
                  >
                    {t('common.action.cancel')}
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelect(library.id)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                    color: 'inherit',
                    padding: 0
                  }}
                >
                <span
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    background: token.colorFillTertiary,
                    color: token.colorTextSecondary,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}
                >
                  <RiBook2Line size={15} />
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: token.colorText }}>
                    {library.name}
                  </div>
                  <div style={{ fontSize: 11.5, color: token.colorTextTertiary }}>
                    {t('notes.library.libraryMeta', {
                      folders: library.folder_count,
                      items: library.item_count
                    })}
                    {library.summary ? ` · ${library.summary}` : ''}
                  </div>
                </span>
                {isActive && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 11.5,
                      color: token.colorTextSecondary
                    }}
                  >
                    <RiCheckLine size={13} />
                    {t('notes.library.current')}
                  </span>
                )}
                </button>
              )}
              {!editing && (
                <Tooltip title={t('notes.library.renameLibrary')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<RiEditLine size={14} />}
                    aria-label={t('notes.library.renameLibrary')}
                    onClick={() => {
                      setEditingId(library.id)
                      setEditingName(library.name)
                    }}
                  />
                </Tooltip>
              )}
              <Tooltip
                title={
                  libraries.length <= 1
                    ? t('notes.library.lastLibraryHint')
                    : t('notes.library.deleteLibrary')
                }
              >
                <Button
                  type="text"
                  size="small"
                  danger
                  disabled={libraries.length <= 1}
                  icon={<RiDeleteBinLine size={14} />}
                  aria-label={t('notes.library.deleteLibrary')}
                  onClick={() => onDeleteLibrary(library)}
                />
              </Tooltip>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

interface FolderDialogProps {
  open: boolean
  mode: 'create' | 'rename'
  initialName?: string
  initialSummary?: string
  initialTags?: string[]
  initialImage?: string | null
  onCancel: () => void
  onSave: (values: {
    name: string
    summary: string | null
    tags: string[]
    image: string | null
  }) => Promise<void> | void
}

export const FolderDialog: React.FC<FolderDialogProps> = ({
  open,
  mode,
  initialName = '',
  initialSummary = '',
  initialTags = [],
  initialImage = null,
  onCancel,
  onSave
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [name, setName] = useState(initialName)
  const [summary, setSummary] = useState(initialSummary)
  const [tags, setTags] = useState<string[]>(initialTags)
  const [image, setImage] = useState<string | null>(initialImage)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setName(initialName)
      setSummary(initialSummary)
      setTags(initialTags)
      setImage(initialImage)
      setSaving(false)
    }
  }, [open, initialName, initialSummary, initialTags, initialImage])

  const submit = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    try {
      await onSave({ name: trimmed, summary: summary.trim() || null, tags, image })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={mode === 'create' ? t('notes.library.newFolder') : t('notes.library.renameFolder')}
      onCancel={onCancel}
      onOk={() => void submit()}
      okText={mode === 'create' ? t('notes.library.createFolder') : t('common.action.save')}
      cancelText={t('common.action.cancel')}
      confirmLoading={saving}
      okButtonProps={{ disabled: !name.trim() }}
      width={520}
      destroyOnHidden
    >
      <Space direction="vertical" size={10} style={{ width: '100%' }}>
        <div style={{ fontSize: 12.5, color: token.colorTextSecondary, lineHeight: 1.6 }}>
          {mode === 'create' ? t('notes.library.newFolderDesc') : t('notes.library.renameFolderDesc')}
        </div>
        <Text strong>{t('notes.library.folderName')}</Text>
        <Input
          autoFocus
          maxLength={80}
          value={name}
          placeholder={t('notes.library.folderNamePlaceholder')}
          onChange={(event) => setName(event.target.value)}
          onPressEnter={() => void submit()}
        />
        <Text strong>{t('notes.library.folderSummary')}</Text>
        <Input.TextArea
          value={summary}
          rows={3}
          maxLength={240}
          placeholder={t('notes.library.folderSummaryPlaceholder')}
          onChange={(event) => setSummary(event.target.value)}
        />
        <TagsField value={tags} onChange={setTags} />
        <CoverUploader value={image} onChange={setImage} />
      </Space>
    </Modal>
  )
}

interface DeleteFolderDialogProps {
  open: boolean
  folderName: string
  onCancel: () => void
  /** Resolves true when the folder was deleted and the dialog may close. */
  onConfirm: (deleteContents: boolean) => Promise<boolean> | boolean | void
}

export const DeleteFolderDialog: React.FC<DeleteFolderDialogProps> = ({
  open,
  folderName,
  onCancel,
  onConfirm
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const [deleteContents, setDeleteContents] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setDeleteContents(false)
      setSaving(false)
    }
  }, [open, folderName])

  const submit = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      await onConfirm(deleteContents)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title={t('notes.library.deleteFolderTitle', { name: folderName })}
      onCancel={onCancel}
      onOk={() => void submit()}
      okText={t('common.action.delete')}
      okButtonProps={{ danger: true }}
      cancelText={t('common.action.cancel')}
      confirmLoading={saving}
      width={440}
      destroyOnHidden
    >
      <div style={{ fontSize: 12.5, color: token.colorTextSecondary, lineHeight: 1.6 }}>
        {t('notes.library.deleteFolderContent')}
      </div>
      <div
        style={{
          marginTop: 12,
          padding: '10px 12px',
          borderRadius: 8,
          border: `1px solid ${deleteContents ? token.colorErrorBorder : token.colorBorderSecondary}`,
          background: deleteContents ? token.colorErrorBg : token.colorFillQuaternary
        }}
      >
        <Checkbox
          checked={deleteContents}
          onChange={(event) => setDeleteContents(event.target.checked)}
        >
          <span style={{ fontSize: 13, color: token.colorText }}>
            {t('notes.library.deleteFolderContentsOption')}
          </span>
        </Checkbox>
        <div
          style={{
            marginTop: 6,
            fontSize: 12,
            lineHeight: 1.5,
            color: deleteContents ? token.colorError : token.colorTextTertiary
          }}
        >
          {deleteContents
            ? t('notes.library.deleteFolderContentsHint')
            : t('notes.library.deleteFolderMoveHint')}
        </div>
      </div>
    </Modal>
  )
}
