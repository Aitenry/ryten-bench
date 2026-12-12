/**
 * "Rename conversation" dialog for the harness sidebar.
 *
 * Extracted from `HarnessSidebar` (same interaction as the workspace rename: one input line +
 * save). The dialog owns the transient state (input value, saving flag), the title
 * normalization, and the validation / success / failure feedback; it persists the title itself
 * through `harnessApi`. The sidebar keeps the list refresh that has to show the new title
 * (active conversation list + the archived group), which it receives through `onRenamed`.
 *
 * Open state is derived from `topic`: a non-null conversation means "dialog open"; closing
 * (cancel or successful save) clears it through `onClose`.
 */
import React, { useCallback, useLayoutEffect, useState } from 'react'
import { Input, Modal } from '@renderer/ui'
import { useMessage } from '@renderer/hooks/useMessage'
import { useTranslation } from '@renderer/i18n'
import { harnessApi } from '../../api/harness'
import type { HarnessTopicRow } from '../../../../shared/harness/types'

interface Props {
  /** Conversation whose title is being edited; `null` = dialog closed */
  topic: HarnessTopicRow | null
  /** Close without saving (also called after a successful save) */
  onClose: () => void
  /** The new title has been persisted: refresh the lists that display it (sidebar business logic) */
  onRenamed: (topic: HarnessTopicRow) => void | Promise<void>
}

/** Generated titles may carry newlines / repeated spaces: the input line is single-line */
const normalizeTitle = (title: string): string => title.replace(/\s+/g, ' ').trim()

const TopicRenameDialog: React.FC<Props> = ({ topic, onClose, onRenamed }) => {
  const { t } = useTranslation()
  const { viewMessage } = useMessage()
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  // Seed the input with the current title whenever another conversation is opened.
  // Layout effect (not effect): the dialog renders `open` first, so the previous title must be
  // replaced before the browser paints, otherwise one frame shows the stale value.
  useLayoutEffect(() => {
    if (!topic) return
    setName(normalizeTitle(topic.title))
    setSaving(false)
  }, [topic])

  const handleSave = useCallback(async (): Promise<void> => {
    if (!topic) return
    const title = name.trim()
    if (!title) {
      viewMessage('topic-rename-validate', 'warning', t('harness.sidebar.topicNameRequired'))
      return
    }
    try {
      setSaving(true)
      await harnessApi.harness.updateTopic(topic.id, { title })
      onClose()
      await onRenamed(topic)
      viewMessage('topic-rename-done', 'success', t('harness.sidebar.topicRenameSuccess'), 2)
    } catch (err) {
      console.error('Failed to rename topic:', err)
      viewMessage('topic-rename-error', 'error', t('harness.sidebar.topicRenameFailed'))
    } finally {
      setSaving(false)
    }
  }, [name, topic, onClose, onRenamed, viewMessage, t])

  return (
    <Modal
      title={t('harness.sidebar.topicRenameTitle')}
      open={topic !== null}
      onCancel={onClose}
      onOk={handleSave}
      okText={t('common.action.save')}
      cancelText={t('common.action.cancel')}
      confirmLoading={saving}
      width={380}
    >
      <Input
        autoFocus
        data-topic-field="rename"
        placeholder={t('harness.sidebar.topicNamePlaceholder')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onPressEnter={handleSave}
      />
    </Modal>
  )
}

export default TopicRenameDialog
