import React, { useCallback, useEffect, useState } from 'react'
import { Modal, Input, DatePicker, Select, Typography } from '@renderer/ui'
import type { TFunction } from 'i18next'
import dayjs, { type Dayjs } from 'dayjs'
import { useTranslation } from '@renderer/i18n'
import { getTagsArray } from '@renderer/utils/document'
import type { TodoItem } from '../../../types/notes'
import CoverUploader from '../CoverUploader'
import TagsField from '../TagsField'

const { Text } = Typography

/* Module-level plain function: calls no hooks; the caller passes the translator in */
const getStatusOptions = (
  t: TFunction,
  currentStatus: number
): { value: number; label: string }[] => {
  if (currentStatus === 1) {
    return [
      { value: 1, label: t('notes.status.doing') },
      { value: 2, label: t('notes.status.done') }
    ]
  }
  return [
    { value: 0, label: t('notes.status.pending') },
    { value: 1, label: t('notes.status.doing') },
    { value: 2, label: t('notes.status.done') }
  ]
}

/* ──────────── Types ──────────── */

export interface TodoFormValues {
  title: string
  due_date: string | null
  priority: number
  status: number
  summary: string | null
  tags: string[]
  image: string | null
}

export interface TodoEditModalProps {
  editModalOpen: boolean
  currentTodo: TodoItem | null
  /** Current cover data URL from the library snapshot (TodoItemRow stores only image_id). */
  currentCover?: string | null
  onEditClose: () => void
  onEditSave: (values: TodoFormValues) => Promise<void>
}

/* ──────────── Component ──────────── */

const TodoEditModal: React.FC<TodoEditModalProps> = ({
  editModalOpen,
  currentTodo,
  currentCover = null,
  onEditClose,
  onEditSave
}) => {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [dueDate, setDueDate] = useState<Dayjs | null>(null)
  const [priority, setPriority] = useState(0)
  const [status, setStatus] = useState(0)
  const [summary, setSummary] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [image, setImage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Sync the form when the selected todo changes or the dialog reopens.
  useEffect(() => {
    if (!editModalOpen || !currentTodo) return
    setTitle(currentTodo.title)
    setDueDate(currentTodo.due_date ? dayjs(currentTodo.due_date) : null)
    setPriority(currentTodo.priority ?? 0)
    setStatus(currentTodo.status ?? 0)
    setSummary(currentTodo.summary ?? '')
    setTags(getTagsArray(currentTodo.tags))
    setImage(currentCover ?? null)
  }, [editModalOpen, currentTodo, currentCover])

  const handleSave = useCallback(async (): Promise<void> => {
    if (!title.trim()) return
    setSaving(true)
    try {
      await onEditSave({
        title: title.trim(),
        due_date: dueDate ? dueDate.format('YYYY-MM-DD') : null,
        priority,
        status,
        summary: summary.trim() || null,
        tags,
        image
      })
    } finally {
      setSaving(false)
    }
  }, [title, dueDate, priority, status, summary, tags, image, onEditSave])

  return (
    <Modal
      title={t('notes.todo.editTitle')}
      open={editModalOpen}
      onOk={() => void handleSave()}
      onCancel={onEditClose}
      width={520}
      centered
      confirmLoading={saving}
      okButtonProps={{ disabled: !title.trim() }}
      okText={t('common.action.save')}
      cancelText={t('common.action.cancel')}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
            {t('notes.field.title')}
          </Text>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('notes.todo.titlePlaceholder')}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
          <div>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {t('notes.field.status')}
            </Text>
            <Select
              style={{ width: '100%' }}
              value={status}
              onChange={(value: number) => setStatus(value)}
              options={getStatusOptions(t, currentTodo?.status ?? 0)}
            />
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {t('notes.field.priority')}
            </Text>
            <Select
              style={{ width: '100%' }}
              value={priority}
              onChange={(value: number) => setPriority(value)}
              options={[0, 1, 2, 3, 4, 5, 6, 7].map((level) => ({
                value: level,
                label: `P${level}`
              }))}
            />
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {t('notes.field.dueDate')}
            </Text>
            <DatePicker
              style={{ width: '100%' }}
              popupStyle={{ minWidth: 0 }}
              value={dueDate}
              onChange={(value: Dayjs | null) => setDueDate(value)}
              placeholder={t('common.message.pleaseSelect', { field: t('notes.field.dueDate') })}
              format="YYYY-MM-DD"
            />
          </div>
        </div>

        <div>
          <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
            {t('notes.field.summary')}
          </Text>
          <Input.TextArea
            placeholder={t('notes.props.summaryPlaceholder')}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            maxLength={500}
            autoSize={{ minRows: 2, maxRows: 5 }}
          />
        </div>

        <TagsField value={tags} onChange={setTags} />
        <CoverUploader value={image} onChange={setImage} />
      </div>
    </Modal>
  )
}

export default TodoEditModal
