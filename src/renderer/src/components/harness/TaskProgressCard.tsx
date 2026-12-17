import React, { useState, useEffect, useRef } from 'react'
import { theme } from '@renderer/ui'
import { RiListCheck2, RiArrowDownSLine, RiCheckboxCircleFill } from '@remixicon/react'
import { Trans } from '@renderer/i18n'

import type { TodoItem } from '../../../../shared/harness/types'
import { harnessApi } from '../../api/harness'

/** Monospace digits: counts use monospace glyphs so the row does not jitter as digit counts change */
const MONO_FONT = "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace"

/** Remember the collapsed/expanded state across app restarts */
const EXPANDED_STORAGE_KEY = 'harness-task-card-expanded'

function readInitialExpanded(): boolean {
  try {
    const raw = window.localStorage.getItem(EXPANDED_STORAGE_KEY)
    return raw === null ? true : raw === '1'
  } catch {
    return true
  }
}

/**
 * In-progress task card — shows above the input the plan the model made during the conversation
 *
 * Data source: the conversation todo list written by the write_todos tool (a process-level
 * singleton in the main process, isolated by topicId); each write broadcasts a
 * harness-todos-updated event, which this component listens to live.
 * - Only the visible list of the current conversation (matching topicId) is shown. Visibility is
 *   turn-scoped in the main process: the previous list (finished or not, including a persisted one
 *   hydrated after the turn starts) is hidden when the next turn starts (and an empty one is
 *   broadcast), so old task content cannot linger or reappear above the composer. The model's next
 *   write_todos reveals the new turn's list. Remounting (question/approval branch) reads the same
 *   turn-scoped view instead of the old list;
 * - The card **stays visible after the turn ends** (6/6 completed) until the next turn starts;
 * - The header can be clicked to collapse/expand; completed tasks are grayed out (kept in the list
 *   for counting).
 */
const TaskProgressCard: React.FC<{ currentTopicId: number | null }> = ({ currentTopicId }) => {
  const {
    token: {
      colorBgLayout,
      colorBorder,
      colorBorderSecondary,
      colorText,
      colorTextSecondary,
      colorTextTertiary,
      colorPrimary,
      colorSuccess
    }
  } = theme.useToken()

  const [todos, setTodos] = useState<TodoItem[]>([])
  const [expanded, setExpanded] = useState(readInitialExpanded)

  const toggleExpanded = (): void => {
    const next = !expanded
    setExpanded(next)
    try {
      window.localStorage.setItem(EXPANDED_STORAGE_KEY, next ? '1' : '0')
    } catch {
      // Storage unavailable: keep the in-memory state for this session
    }
  }

  // Hold the current topicId in a ref so changes do not resubscribe
  const currentTopicIdRef = useRef(currentTopicId)
  currentTopicIdRef.current = currentTopicId
  /**
   * Sequence of live visibility updates for the current topic.
   *
   * A remount fetch and a `harness-todos-updated` broadcast can race: the fetch may have been
   * served from the old visible list just before `beginTurn` broadcast an empty one, and its late
   * response would then resurrect the card. Any broadcast received after the request started wins.
   */
  const updateSeqRef = useRef(0)

  useEffect(() => {
    // Topic switch: clear the old list and wait for the new topic's write events
    setTodos([])
    const unsubscribe = harnessApi.harness.onHarnessTodosUpdated((data) => {
      if (data.topicId === currentTopicIdRef.current) {
        updateSeqRef.current += 1
        setTodos(data.todos)
      }
    })
    // Fetch the current topic's list once: the card is remounted after page/topic switches, and
    // subscribing only to "write broadcasts" would leave it empty until the model's next
    // write_todos (the card would appear to vanish)
    if (currentTopicId !== null) {
      let cancelled = false
      const requestSeq = updateSeqRef.current
      void harnessApi.harness
        .getHarnessTodos(currentTopicId)
        .then((todos) => {
          // Discard if the topic changed meanwhile (the latest topic's list wins), or if a live
          // broadcast landed after this request was issued (older fetched state must not win)
          if (
            !cancelled &&
            currentTopicIdRef.current === currentTopicId &&
            updateSeqRef.current === requestSeq
          ) {
            setTodos(todos)
          }
        })
        .catch((error) => console.error('Failed to load harness todos:', error))
      return () => {
        cancelled = true
        unsubscribe()
      }
    }
    return unsubscribe
  }, [currentTopicId])

  // New rounds are cleared by the main process (`beginTurn` broadcasts an empty list when a
  // finished previous checklist yields). The renderer must not clear on its own send event: an
  // unfinished list stays visible across the turn boundary by design, and the main process already
  // broadcasts the resulting visible list to every mounted card.

  // Show the card whenever a list exists (including the all-completed state)
  const completedCount = todos.filter((t) => t.status === 'completed').length
  const inProgressCount = todos.filter((t) => t.status === 'in_progress').length
  if (todos.length === 0) return null

  return (
    <div
      style={{
        border: `1px solid ${colorBorder}`,
        borderRadius: 14,
        background: colorBgLayout,
        marginBottom: 10,
        overflow: 'hidden'
      }}
    >
      {/* In-progress state: a thin ring spinner (primary-colored top arc, smooth rotation) */}
      <style>{`
        @keyframes task-card-spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
      {/* Header bar: click to collapse/expand */}
      <button
        type="button"
        onClick={toggleExpanded}
        aria-expanded={expanded}
        data-task-card-expanded={expanded ? '1' : '0'}
        className="flex items-center w-full border-none cursor-pointer transition-colors"
        style={{
          gap: 8,
          padding: '9px 14px',
          background: 'transparent',
          textAlign: 'left',
          borderRadius: 0
        }}
        onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(128,128,128,0.07)')}
        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
      >
        <RiListCheck2 size={15} style={{ color: colorTextSecondary, flexShrink: 0 }} />
        <span style={{ fontSize: 13, fontWeight: 600, color: colorText }}>
          <Trans
            i18nKey="harness.taskCard.completed"
            values={{ done: completedCount, total: todos.length }}
            components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
          />
        </span>
        {inProgressCount > 0 && (
          <span style={{ fontSize: 12, color: colorTextTertiary }}>
            <Trans
              i18nKey="harness.taskCard.inProgress"
              count={inProgressCount}
              components={{ mono: <span style={{ fontFamily: MONO_FONT }} /> }}
            />
          </span>
        )}
        <RiArrowDownSLine
          size={16}
          style={{
            marginLeft: 'auto',
            color: colorTextTertiary,
            flexShrink: 0,
            transform: expanded ? 'rotate(180deg)' : 'none',
            transition: 'transform 0.2s'
          }}
        />
      </button>

      {/* Task list */}
      {expanded && (
        <div
          className="custom-scrollbar"
          style={{ maxHeight: 220, overflowY: 'auto', padding: '2px 14px 10px' }}
        >
          {todos.map((t, i) => {
            const done = t.status === 'completed'
            return (
              <div key={i} className="flex items-start gap-2.5" style={{ padding: '5px 0' }}>
                {done ? (
                  <RiCheckboxCircleFill
                    size={16}
                    // Completed = green (same semantics as message-area section headers / lists; previously primary blue)
                    style={{ color: colorSuccess, marginTop: 2, flexShrink: 0 }}
                  />
                ) : t.status === 'in_progress' ? (
                  <span
                    style={{
                      width: 16,
                      height: 16,
                      marginTop: 2,
                      flexShrink: 0,
                      borderRadius: '50%',
                      border: `1.5px solid ${colorBorderSecondary}`,
                      borderTopColor: colorPrimary,
                      animation: 'task-card-spin 0.8s linear infinite'
                    }}
                  />
                ) : (
                  <span
                    style={{
                      width: 16,
                      height: 16,
                      marginTop: 2,
                      flexShrink: 0,
                      borderRadius: '50%',
                      border: `1.5px dashed ${colorBorderSecondary}`
                    }}
                  />
                )}
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13.5,
                      lineHeight: '20px',
                      wordBreak: 'break-word',
                      color: done ? colorTextTertiary : colorText
                    }}
                  >
                    {t.content}
                  </div>
                  {t.status === 'in_progress' && t.activeForm && (
                    <div style={{ fontSize: 11, lineHeight: '16px', color: colorTextTertiary }}>
                      {t.activeForm}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default TaskProgressCard
