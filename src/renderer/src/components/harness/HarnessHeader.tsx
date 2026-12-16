import React, { useEffect, useRef, useState } from 'react'
import { Button, theme } from '@renderer/ui'
import {
  RiAiAgentLine,
  RiArrowLeftLine,
  RiArrowRightSLine,
  RiLayoutRightLine,
  RiLayoutRightFill
} from '@remixicon/react'
import { useTranslation } from '@renderer/i18n'
import BackgroundJobsButton from './BackgroundJobsButton'
import BackgroundJobsTray from './BackgroundJobsTray'
import CollabButton from './CollabButton'
import { HARNESS_MENU_WIDTH } from './menuSizing'
import { HARNESS_TOP_BAR_HEIGHT } from '../../utils/harness/topBarLayout'
import { useBackgroundJobs } from '../../hooks/harness/useBackgroundJobs'
import type { SubagentSessionRow } from '../../../../shared/harness/types'
import type { TFunction } from 'i18next'

/** Subagent status text for the top bar breadcrumb (same wording as the background agent list) */
const headerSubagentStatusText = (t: TFunction, breadcrumb: HeaderSubagentBreadcrumb): string => {
  if (breadcrumb.status === 'running') return t('harness.backgroundAgents.running')
  if (breadcrumb.status === 'inactive') return t('harness.backgroundAgents.inactive')
  if (breadcrumb.lastStatus === 'failed') return t('harness.backgroundAgents.failed')
  if (breadcrumb.lastStatus === 'killed') return t('harness.backgroundAgents.killed')
  return t('harness.backgroundAgents.completed')
}

/** Subagent status color for the top bar breadcrumb (one semantic palette for dark/light, matching the background agent list) */
const headerSubagentStatusColor = (breadcrumb: HeaderSubagentBreadcrumb): string => {
  if (breadcrumb.status === 'running') return 'var(--rb-text)'
  if (breadcrumb.status === 'inactive') return '#8c8c8c'
  if (breadcrumb.lastStatus === 'failed') return '#ef4444'
  if (breadcrumb.lastStatus === 'killed') return '#8c8c8c'
  return '#52c41a'
}

/** Background subagent currently being viewed (its breadcrumb sits in the top bar and takes no extra row) */
export interface HeaderSubagentBreadcrumb {
  agentId: string
  name: string
  status: 'running' | 'idle' | 'inactive'
  lastStatus?: 'completed' | 'failed' | 'killed'
  queuedMessages: number
}

interface HarnessHeaderProps {
  /** Whether the "Start" panel on the right is open (the top button shows an active state) */
  startOpen: boolean
  /** Top button: open/collapse the "Start" tool panel on the right */
  onToggleStart: () => void
  colorBorderSecondary: string
  currentTopicId: number | null
  /** Clicking a background subagent in the top bar: the main conversation area switches to that subagent's streaming session (see SubagentConversationView) */
  onSelectSubagent?: (agent: SubagentSessionRow) => void
  /** Subagent currently being viewed (highlighted in the entry list; null when back on the main conversation) */
  activeSubagentId?: string | null
  /**
   * The subagent currently being viewed: when non-null, the left side of the top bar becomes
   * the breadcrumb "← Back to main agent | Main agent › Subagent name" (user requirement of
   * 2026-11-26: the breadcrumb content goes in the top bar, and the subagent name uses the same
   * font size as the main agent).
   */
  subagentBreadcrumb?: HeaderSubagentBreadcrumb | null
  onBackToMainAgent?: () => void
}

/**
 * Top bar above the conversation message area.
 *
 * Only view-related actions live here (background agent entry / background job entry / workspace
 * panel toggle); the **conversation title is not shown** — the conversation is already
 * highlighted in the system sidebar on the left (user requirement of 2026-11-19: no title at the
 * top; later clarified as "the panel buttons must sit at the top of the conversation messages,
 * make a top bar, don't put them inside the input box").
 * A blank conversation has no messages, so this bar is not rendered and the input box and
 * welcome text are centered together (see isWelcomeMode in Index).
 *
 * 2026-11-26: the background jobs (execute run_in_background) entry sits on the **left** at the
 * position marked by the user, while background agents and the panel toggle remain on the
 * right — the circled area on the left is the "circled region" mentioned originally.
 * Later that same day, per the design confirmed by the user, it changed to an "inline top tray":
 * clicking the button expands job rows below the title bar, each row with collapsible output on
 * the left and a stop action on the right, no longer using Popover / Modal.
 *
 * 2026-11-29: the tray is now a **floating overlay** anchored under the top bar (user request:
 * it must not take space away from the conversation). It paints above the message area, has its
 * own elevated surface, and the header/top bar keeps its normal height, so the messages below
 * are not pushed down. The jobs entry itself moved out of the left cluster to sit right after the
 * subagent/collab entry, and the panel is pinned to the right at the collab popover's 396px width
 * instead of spanning the whole conversation (user request: "put it after the subagent entry, same width as the menu").
 */
const HarnessHeader: React.FC<HarnessHeaderProps> = ({
  startOpen,
  onToggleStart,
  colorBorderSecondary,
  currentTopicId,
  onSelectSubagent,
  activeSubagentId,
  subagentBreadcrumb,
  onBackToMainAgent
}) => {
  const { t } = useTranslation()
  const { token } = theme.useToken()
  const { jobs, refresh, stopJob, peekOutput } = useBackgroundJobs(currentTopicId)
  // Collapsed by default; the top-bar button toggles the tray.
  const [jobsOpen, setJobsOpen] = useState(false)
  /** The two top-bar menus are mutually exclusive; their open state lives here (controlled) */
  const [collabOpen, setCollabOpen] = useState(false)
  /** Jobs panel element: outside-click detection (same behaviour as the collaboration menu) */
  const jobsPanelRef = useRef<HTMLDivElement | null>(null)

  // Clicking blank space (or pressing Esc) dismisses the jobs tray; clicks inside the panel and
  // on its trigger button are ignored so the tray can still be used normally.
  useEffect(() => {
    if (!jobsOpen) return
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (
        jobsPanelRef.current?.contains(target) ||
        target.closest('[data-background-jobs-button]')
      ) {
        return
      }
      setJobsOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setJobsOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [jobsOpen])

  // Switching topics: collapse both menus (agents/tasks/jobs are isolated per topicId)
  useEffect(() => {
    setJobsOpen(false)
    setCollabOpen(false)
  }, [currentTopicId])

  // All jobs were cleared (e.g. the topic was deleted): the tray must not remain as an empty shell
  useEffect(() => {
    if (jobs.length === 0) setJobsOpen(false)
  }, [jobs.length])

  const toggleJobs = (): void => {
    const next = !jobsOpen
    setJobsOpen(next)
    if (next) {
      // Mutual exclusion: opening the jobs tray closes the collaboration menu
      setCollabOpen(false)
      void refresh()
    }
  }

  const handleCollabOpenChange = (next: boolean): void => {
    setCollabOpen(next)
    // Mutual exclusion: opening the collaboration menu closes the jobs tray
    if (next) setJobsOpen(false)
  }

  return (
    <div className="harness-topbar" style={{ position: 'relative', flexShrink: 0, zIndex: 40 }}>
      <div
        className="shell-topbar justify-between px-3"
        data-topbar-breadcrumb={subagentBreadcrumb ? '1' : '0'}
        style={{
          /* Same height as the first row of every right-hand panel (HARNESS_TOP_BAR_HEIGHT),
             otherwise the message area starts above the right panel's body (user report
             2026-12-08). The border is included in the height so all top bars end on one line. */
          height: HARNESS_TOP_BAR_HEIGHT,
          boxSizing: 'border-box',
          /* Keep a minimum gap between the breadcrumb and the right-hand entries: when the
             breadcrumb's ellipsis shrinks to fit, flex justify-between alone leaves no space once
             the two clusters fill the row. */
          gap: 12,
          borderBottom: `1px solid ${colorBorderSecondary}`
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0" style={{ overflow: 'hidden' }}>
          {subagentBreadcrumb ? (
            <>
              <Button
                type="text"
                size="small"
                data-header-back-to-main="1"
                icon={<RiArrowLeftLine size={15} />}
                onClick={onBackToMainAgent}
                title={t('harness.backgroundAgents.conversation.backToMain')}
              >
                <span style={{ fontSize: 12 }}>
                  {t('harness.backgroundAgents.conversation.backToMain')}
                </span>
              </Button>
              <span
                aria-hidden="true"
                style={{ width: 1, height: 16, background: colorBorderSecondary, flexShrink: 0 }}
              />
              <span className="flex items-center gap-1.5 min-w-0">
                <RiAiAgentLine
                  size={15}
                  style={{ color: token.colorTextSecondary, flexShrink: 0 }}
                />
                <span style={{ fontSize: 12, color: token.colorTextTertiary, flexShrink: 0 }}>
                  {t('harness.backgroundAgents.conversation.breadcrumbMain')}
                </span>
                <RiArrowRightSLine
                  size={14}
                  style={{ color: token.colorTextTertiary, flexShrink: 0 }}
                />
                <span
                  data-header-subagent-name={subagentBreadcrumb.agentId}
                  title={subagentBreadcrumb.name}
                  style={{
                    maxWidth: 360,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    /* Same font size and weight as "Main Agent" (user requirement: the subagent title must not look out of place next to it) */
                    fontSize: 12,
                    fontWeight: 400,
                    color: token.colorText
                  }}
                >
                  {subagentBreadcrumb.name}
                </span>
                {subagentBreadcrumb.queuedMessages > 0 ? (
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5"
                    style={{
                      background: token.colorFillTertiary,
                      color: token.colorTextSecondary,
                      fontSize: 10.5
                    }}
                  >
                    {t('harness.backgroundAgents.conversation.queuedCount', {
                      count: subagentBreadcrumb.queuedMessages
                    })}
                  </span>
                ) : null}
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    flexShrink: 0,
                    marginLeft: 2,
                    color: headerSubagentStatusColor(subagentBreadcrumb),
                    fontSize: 11
                  }}
                >
                  <span
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: '50%',
                      background: headerSubagentStatusColor(subagentBreadcrumb)
                    }}
                  />
                  {headerSubagentStatusText(t, subagentBreadcrumb)}
                </span>
              </span>
            </>
          ) : null}
        </div>
        <div className="flex items-center gap-2.5" style={{ flexShrink: 0 }}>
          {/* "Background jobs" sits right after the subagent/collab entry (user request
              2026-11-29: move it out of the left cluster, next to the subagent entry) */}
          <CollabButton
            currentTopicId={currentTopicId}
            onSelectAgent={onSelectSubagent}
            activeAgentId={activeSubagentId}
            open={collabOpen}
            onOpenChange={handleCollabOpenChange}
          />
          <BackgroundJobsButton jobs={jobs} open={jobsOpen} onToggle={toggleJobs} />
          <Button
            type="text"
            size="small"
            data-harness-start-toggle="1"
            title={t('harness.header.openStart')}
            icon={startOpen ? <RiLayoutRightFill size={16} /> : <RiLayoutRightLine size={16} />}
            onClick={onToggleStart}
          />
          {jobsOpen && jobs.length > 0 ? (
            /* Floating overlay: pinned to the far right of the top bar (same right edge and
               responsive width as the collaboration menu), never in the flex flow — opening it
               cannot shrink or push the message area. */
            <div
              ref={jobsPanelRef}
              data-background-jobs-floating="1"
              style={{
                position: 'absolute',
                /* Positioned against the header wrapper (full conversation width): 20px from the
                   right edge so the conversation scrollbar does not visually glue to the panel;
                   still reads as "hugging the right side" with a visible gap (user request). */
                top: 'calc(100% + 8px)',
                right: 20,
                width: HARNESS_MENU_WIDTH,
                maxWidth: 'calc(100% - 40px)',
                zIndex: 41
              }}
            >
              <BackgroundJobsTray
                key={currentTopicId ?? 'none'}
                jobs={jobs}
                onStop={stopJob}
                peekOutput={peekOutput}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default HarnessHeader
