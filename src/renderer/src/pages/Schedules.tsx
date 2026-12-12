/**
 * Standalone scheduled-tasks page (below "Plugin repository" in the sidebar) — replaces the old "Scheduled tasks" page hidden in settings.
 *
 * Layout follows the mockup: page header (title/description/refresh/new) → segmented filter + search → summary row →
 * card grid (all action icons before the `⋯` in the top-right corner). Data comes from the main-process database (tables
 * `scheduled_tasks` / `scheduled_task_runs`) and shares the same storage with the `schedule_*` model tools.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { App, Button, Empty, Input, Segmented, Spin, theme } from '@renderer/ui'
import { RiAddLine, RiRefreshLine, RiSearchLine } from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import {
  harnessApi,
  type ScheduleRunView,
  type ScheduleView,
  type ScheduleWhenView
} from '../api/harness'
import ScheduleCard from '../components/harness/schedules/ScheduleCard'
import ScheduleEditorModal from '../components/harness/schedules/ScheduleEditorModal'
import ScheduleRunPanel from '../components/harness/schedules/ScheduleRunPanel'
import ScheduleRunsModal from '../components/harness/schedules/ScheduleRunsModal'
import { formatRelativeDay } from '../utils/schedules/format'
import { requestOpenFile } from '../utils/harness/pending-file'
import { requestOpenTopic } from '../utils/harness/open-topic-request'
import type { HarnessTopicRow } from '../../../shared/harness/types'

type Filter = 'all' | 'enabled' | 'paused'

const Schedules: React.FC = () => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { message, modal } = App.useApp()

  const [tasks, setTasks] = useState<ScheduleView[]>([])
  const [topicTitles, setTopicTitles] = useState<Record<number, string>>({})
  /** Full topic rows: needed by the run panel's "open conversation" (it needs the real row) */
  const [topicRows, setTopicRows] = useState<Map<number, HarnessTopicRow>>(new Map())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingTask, setEditingTask] = useState<ScheduleView | null>(null)
  const [runsTask, setRunsTask] = useState<ScheduleView | null>(null)
  /** Floating run-detail panel (opened from one row of the run history) */
  const [runPanel, setRunPanel] = useState<{ task: ScheduleView; run: ScheduleRunView } | null>(
    null
  )
  /** A run-panel "re-run" is in flight (the panel button shows progress) */
  const [rerunning, setRerunning] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      // Tasks may point at sessions in any mode/workspace, so the title map must cover every workspace (including chat mode)
      const [scheduleRows, allWorkspaces, chatResult] = await Promise.all([
        harnessApi.harness.listSchedules(),
        harnessApi.harness.getAllWorkspaces().catch(() => []),
        harnessApi.harness.chatWorkspaces().catch(() => null)
      ])
      const workspaceIds = new Set<number>(allWorkspaces.map((row) => row.id))
      if (chatResult?.ok && chatResult.data) {
        for (const id of chatResult.data.ids) workspaceIds.add(id)
      }
      const topicLists = await Promise.all(
        Array.from(workspaceIds).map((id) => harnessApi.harness.getAllTopics(id).catch(() => []))
      )
      const titles: Record<number, string> = {}
      const rowsById = new Map<number, HarnessTopicRow>()
      for (const rows of topicLists) {
        for (const row of rows) {
          titles[row.id] = row.title ?? ''
          rowsById.set(row.id, row)
        }
      }
      setTasks(scheduleRows)
      setTopicTitles(titles)
      setTopicRows(rowsById)
    } catch (error) {
      message.error(t('schedulesPage.loadFailed', { reason: String(error) }))
      setTasks([])
    } finally {
      setLoading(false)
    }
  }, [message, t])

  useEffect(() => {
    void load()
  }, [load])

  const topicTitle = useCallback(
    (topicId: number): string | undefined => {
      const title = topicTitles[topicId]
      return title ? title : undefined
    },
    [topicTitles]
  )

  /**
   * Re-read a conversation row before opening it: `topicRows` is a snapshot from page load, and a
   * conversation deleted in the meantime must report clearly instead of opening a dead session.
   */
  const resolveTopicRow = useCallback(
    async (topicId: number): Promise<HarnessTopicRow | null> => {
      try {
        const [row] = await harnessApi.harness.getTopicById(topicId)
        if (row) return row
      } catch {
        // Fall back to the page-load snapshot below
      }
      return topicRows.get(topicId) ?? null
    },
    [topicRows]
  )

  /**
   * Run panel → select the conversation that run executed in, then show it.
   *
   * The handoff goes to the assistant sidebar, which also switches the mode tab and the active
   * workspace: a session of another mode used to open with the tab still on the previous side
   * (user report 2026-12-01).
   */
  const openConversation = useCallback(
    async (topicId: number): Promise<void> => {
      const row = await resolveTopicRow(topicId)
      if (!row) {
        message.error(t('schedulesPage.conversationMissing'))
        return
      }
      requestOpenTopic(row)
    },
    [message, resolveTopicRow, t]
  )

  /** Run panel → open one artifact: switch to the run's conversation first, then open the file in it */
  const openArtifact = useCallback(
    (path: string): void => {
      const topicId = runPanel?.run?.topicId ?? 0
      if (!topicId) return
      void resolveTopicRow(topicId).then((row) => {
        if (!row) {
          message.error(t('schedulesPage.conversationMissing'))
          return
        }
        requestOpenFile(path)
        requestOpenTopic(row)
      })
    },
    [message, resolveTopicRow, runPanel, t]
  )

  /** Run panel → re-execute this record, overwriting its data (same row, no new history entry) */
  const handleRerunRun = useCallback((): void => {
    if (!runPanel || rerunning) return
    const target = runPanel
    const execute = async (): Promise<void> => {
      setRerunning(true)
      try {
        const result = await harnessApi.harness.rerunScheduleRun({
          taskId: target.task.id,
          runId: target.run.id
        })
        if (!result.ok) {
          // Fixed-session tasks cascade with their conversation: the task and this record are gone,
          // so there is nothing left to overwrite. Close the stale panel and refresh the list.
          if (result.error === 'not-found' || result.error === 'run-not-found') {
            message.error(t('schedulesPage.runPanelRerunRecordGone'))
            setRunPanel(null)
            void load()
            return
          }
          const key =
            result.error === 'target-missing'
              ? 'schedulesPage.runPanelRerunTargetGone'
              : result.error === 'busy' || result.error === 'not-executed'
                ? 'schedulesPage.runPanelRerunBlocked'
                : 'schedulesPage.runPanelRerunFailed'
          message.error(t(key))
          return
        }
        // Replace the record shown in the panel; the list refreshes inside the panel because
        // the shown run changed.
        setRunPanel((prev) => (prev ? { ...prev, run: result.run } : prev))
        message.success(t('schedulesPage.runPanelRerunDone'))
      } catch {
        message.error(t('schedulesPage.runPanelRerunFailed'))
      } finally {
        setRerunning(false)
      }
    }
    modal.confirm({
      title: t('schedulesPage.runPanelRerunTitle'),
      content: t('schedulesPage.runPanelRerunBody'),
      okText: t('schedulesPage.runPanelRerunConfirm'),
      cancelText: t('schedulesPage.cancel'),
      // Close the dialog immediately and let the panel button show progress: a scheduled run can
      // take minutes, and the page must stay usable meanwhile.
      onOk: () => {
        void execute()
      }
    })
  }, [load, message, modal, rerunning, runPanel, t])

  /** Filter + search, with enabled tasks sorted first by next run */
  const visibleTasks = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return tasks
      .filter((task) => {
        if (filter === 'enabled' && !task.enabled) return false
        if (filter === 'paused' && task.enabled) return false
        if (!keyword) return true
        return (
          task.title.toLowerCase().includes(keyword) || task.prompt.toLowerCase().includes(keyword)
        )
      })
      .sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
        if (a.enabled && b.enabled) {
          return Date.parse(a.nextRunAt ?? '9') - Date.parse(b.nextRunAt ?? '9')
        }
        return 0
      })
  }, [tasks, filter, query])

  const enabledCount = tasks.filter((task) => task.enabled).length
  const nextTask = useMemo(() => {
    const candidates = tasks
      .filter((task) => task.enabled && task.nextRunAt)
      .sort((a, b) => Date.parse(a.nextRunAt ?? '') - Date.parse(b.nextRunAt ?? ''))
    return candidates[0]
  }, [tasks])

  const notifyFailure = (): void => {
    message.error(t('schedulesPage.actionFailed'))
  }

  const handleToggle = useCallback(
    async (task: ScheduleView): Promise<void> => {
      setBusy(true)
      try {
        const result = await harnessApi.harness.updateSchedule({
          id: task.id,
          action: task.enabled ? 'pause' : 'resume'
        })
        if (!result.ok) notifyFailure()
        else await load()
      } catch {
        notifyFailure()
      } finally {
        setBusy(false)
      }
    },
    [load, message, t]
  )

  const handleDelete = useCallback(
    (task: ScheduleView): void => {
      modal.confirm({
        title: t('schedulesPage.deleteTitle', { title: task.title }),
        content: t('schedulesPage.deleteBody'),
        okText: t('schedulesPage.deleteConfirm'),
        okButtonProps: { danger: true },
        cancelText: t('schedulesPage.cancel'),
        onOk: async () => {
          try {
            const result = await harnessApi.harness.updateSchedule({
              id: task.id,
              action: 'delete'
            })
            if (!result.ok) notifyFailure()
            else await load()
          } catch {
            notifyFailure()
          }
        }
      })
    },
    [load, message, modal, t]
  )

  const handleDuplicate = useCallback(
    async (task: ScheduleView): Promise<void> => {
      try {
        const result = await harnessApi.harness.createSchedule({
          topicId: task.topicId,
          targetMode: task.targetMode,
          targetWorkspaceId: task.targetWorkspaceId,
          targetMemoryScope: task.targetMemoryScope,
          agentConfig: task.agentConfig,
          model: task.model,
          title: t('schedulesPage.copyTitle', { title: task.title }),
          prompt: task.prompt,
          when: task.when as ScheduleWhenView
        })
        if (!result.ok) notifyFailure()
        else await load()
      } catch {
        notifyFailure()
      }
    },
    [load, message, t]
  )

  const openNew = (): void => {
    setEditingTask(null)
    setEditorOpen(true)
  }

  const openEdit = (task: ScheduleView): void => {
    setEditingTask(task)
    setEditorOpen(true)
  }

  const summary = nextTask?.nextRunAt
    ? t('schedulesPage.summary', {
        count: String(tasks.length),
        next: t('schedulesPage.nextWithTitle', {
          time: formatRelativeDay(nextTask.nextRunAt, t),
          title: nextTask.title
        })
      })
    : t('schedulesPage.summaryNoNext', { count: String(tasks.length) })

  return (
    <div
      style={{
        height: '100%',
        overflow: 'auto',
        padding: '24px 32px 28px',
        background: token.colorBgContainer
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16 }}>
        <div>
          <div style={{ fontSize: 22, fontWeight: 650, color: token.colorText }}>
            {t('schedulesPage.title')}
          </div>
          <div
            style={{
              marginTop: 6,
              fontSize: 12.8,
              lineHeight: 1.6,
              color: token.colorTextSecondary,
              maxWidth: 640
            }}
          >
            {t('schedulesPage.description')}
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <Button icon={<RiRefreshLine size={14} />} onClick={() => void load()} disabled={loading}>
            {t('schedulesPage.refresh')}
          </Button>
          <Button type="primary" icon={<RiAddLine size={14} />} onClick={openNew}>
            {t('schedulesPage.newTask')}
          </Button>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 20 }}>
        <Segmented
          value={filter}
          onChange={(value) => setFilter(value as Filter)}
          options={[
            { value: 'all', label: `${t('schedulesPage.filterAll')} ${tasks.length}` },
            { value: 'enabled', label: `${t('schedulesPage.filterEnabled')} ${enabledCount}` },
            {
              value: 'paused',
              label: `${t('schedulesPage.filterPaused')} ${tasks.length - enabledCount}`
            }
          ]}
        />
        {/* Summary sits right after the tabs (same row as the search box): it belongs to the
            filter context, not to the card list. */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11.5,
            color: token.colorTextTertiary,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis'
          }}
          title={summary}
        >
          {summary}
        </div>
        <Input
          allowClear
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          prefix={<RiSearchLine size={13} style={{ color: token.colorTextTertiary }} />}
          placeholder={t('schedulesPage.searchPlaceholder')}
          style={{ width: 240, flex: '0 0 auto' }}
        />
      </div>

      {loading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}>
          <Spin />
        </div>
      ) : visibleTasks.length === 0 ? (
        <div
          style={{
            marginTop: 18,
            padding: '48px 24px',
            border: `1px dashed ${token.colorBorderSecondary}`,
            borderRadius: 16,
            background: token.colorFillQuaternary
          }}
        >
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div style={{ color: token.colorTextSecondary, fontSize: 12.8 }}>
                <div style={{ color: token.colorText, fontSize: 13.5, marginBottom: 6 }}>
                  {t('schedulesPage.empty')}
                </div>
                {t('schedulesPage.emptyHint')}
              </div>
            }
          >
            <Button type="primary" icon={<RiAddLine size={14} />} onClick={openNew}>
              {t('schedulesPage.newTask')}
            </Button>
          </Empty>
        </div>
      ) : (
        <div
          style={{
            marginTop: 12,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(330px, 1fr))',
            gap: 14
          }}
        >
          {visibleTasks.map((task) => (
            <ScheduleCard
              key={task.id}
              task={task}
              topicTitle={task.topicId != null ? topicTitle(task.topicId) : undefined}
              busy={busy}
              onPause={(target) => void handleToggle(target)}
              onResume={(target) => void handleToggle(target)}
              onEdit={openEdit}
              onDelete={handleDelete}
              onViewRuns={setRunsTask}
              onDuplicate={(target) => void handleDuplicate(target)}
            />
          ))}
        </div>
      )}

      <ScheduleEditorModal
        open={editorOpen}
        task={editingTask}
        onClose={() => setEditorOpen(false)}
        onSaved={() => void load()}
      />
      <ScheduleRunsModal
        open={runsTask !== null}
        task={runsTask}
        onClose={() => setRunsTask(null)}
        onOpenRun={(run) => {
          // One click from the history list straight into the floating detail panel: the list
          // closes so the two layers never stack.
          if (!runsTask) return
          setRunPanel({ task: runsTask, run })
          setRunsTask(null)
        }}
      />
      <ScheduleRunPanel
        open={runPanel !== null}
        task={runPanel?.task ?? null}
        run={runPanel?.run ?? null}
        onClose={() => setRunPanel(null)}
        onOpenConversation={openConversation}
        onSelectRun={(next) => {
          // Keep the panel open and swap the record; the history list stays closed
          setRunPanel((prev) => (prev ? { ...prev, run: next } : prev))
        }}
        onRerun={handleRerunRun}
        rerunning={rerunning}
        onOpenArtifact={openArtifact}
      />
    </div>
  )
}

export default Schedules
