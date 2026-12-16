import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, theme } from '@renderer/ui'
import { RiArrowRightSLine, RiTeamLine } from '@remixicon/react'
import type { TFunction } from 'i18next'
import { useTranslation } from '@renderer/i18n'
import StarLightBorder from '@renderer/components/effects/StarLightBorder'

import type {
  SubagentSessionRow,
  TeamBoardSnapshot,
  TeamTaskView
} from '../../../../shared/harness/types'
import { harnessApi } from '../../api/harness'
import { topBarEntryAriaLabel } from '../../utils/harness/topBarEntry'
import { HARNESS_MENU_MAX_HEIGHT, HARNESS_MENU_WIDTH } from './menuSizing'
import TopBarEntryContent from './TopBarEntryContent'

/**
 * "Collaboration" entry in the top bar — merges "background subagents" and the "shared task board"
 * into a single entry (option A chosen on 2026-11-26).
 *
 * Style:
 * - The entry is a plain text button ("2 agents · 3 tasks") that doesn't distract from the top
 *   bar; the whole block is hidden when both are empty;
 * - The Popover is 396px wide with two sections: agents / shared tasks;
 * - Each row uses only a 5px status dot plus small status text, no colored pills or blocks;
 * - The owner is a 15px letter avatar (gold for lead), and blocking dependencies show as gold
 *   small text reading "waiting for <blocking task>";
 * - Completed tasks get reduced opacity + strikethrough; row height is a uniform 34px to match the
 *   main conversation's list density.
 *
 * Data: agents = listAgents + onAgentsUpdated; tasks = listTeamTasks + onTeamUpdated.
 * Clicking an agent row opens its conversation view via the top-level Harness page's
 * onSelectAgent; task rows are read-only in v1.
 */
interface CollabButtonProps {
  currentTopicId: number | null
  /** Click a subagent row: switch the main conversation area to its streaming conversation */
  onSelectAgent?: (agent: SubagentSessionRow) => void
  /** Subagent currently being viewed (highlighted in the list) */
  activeAgentId?: string | null
  /**
   * Open state is owned by HarnessHeader (controlled): the collaboration menu and the background
   * jobs tray are mutually exclusive — opening one must close the other (user request 2026-11-29).
   */
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Subagent status: text / color (same scheme as the old top-bar entry, minus the colored pills) */
const agentStatus = (t: TFunction, agent: SubagentSessionRow): { text: string; color: string } => {
  if (agent.status === 'running')
    return { text: t('harness.backgroundAgents.running'), color: 'var(--rb-text-secondary)' }
  if (agent.status === 'inactive')
    return { text: t('harness.backgroundAgents.inactive'), color: '#8c8c8c' }
  if (agent.lastStatus === 'failed')
    return { text: t('harness.backgroundAgents.failed'), color: '#ff7875' }
  if (agent.lastStatus === 'killed')
    return { text: t('harness.backgroundAgents.killed'), color: '#8c8c8c' }
  return { text: t('harness.backgroundAgents.completed'), color: '#73d13d' }
}

/** Task status dot colors: in progress blue / pending gold / completed green */
const taskDotColor = (task: TeamTaskView): string => {
  if (task.status === 'in_progress') return 'var(--rb-text-secondary)'
  if (task.status === 'completed') return '#73d13d'
  return '#d4a72c'
}

/** Task status label + color (right side of a task row, same palette as the dot) */
const taskStatusMeta = (t: TFunction, task: TeamTaskView): { text: string; color: string } => {
  if (task.status === 'in_progress') {
    return { text: t('harness.collab.taskStatusInProgress'), color: 'var(--rb-text-secondary)' }
  }
  if (task.status === 'completed') {
    return { text: t('harness.collab.taskStatusCompleted'), color: '#73d13d' }
  }
  return { text: t('harness.collab.taskStatusPending'), color: '#d4a72c' }
}

/**
 * Session labels are stored as "<name><separator><task>", where zh labels use a fullwidth
 * colon and en labels a plain colon. Rows show the name and the task brief as separate
 * segments so the name never gets lost inside a long label. The
 * prefix of the stored label is the displayed name (it may be a renamed agent), so split there
 * instead of relying on `agent.name`.
 */
function splitAgentLabel(agent: SubagentSessionRow): { name: string; brief: string } {
  const zhIndex = agent.label.indexOf('\uFF1A') // U+FF1A: fullwidth colon
  if (zhIndex > 0) {
    return { name: agent.label.slice(0, zhIndex), brief: agent.label.slice(zhIndex + 1) }
  }
  const enIndex = agent.label.indexOf(': ')
  if (enIndex > 0) {
    return { name: agent.label.slice(0, enIndex), brief: agent.label.slice(enIndex + 2) }
  }
  return { name: agent.label, brief: '' }
}

/** Compact token count: raw below 1000, otherwise k with one decimal */
function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`
  return `${(tokens / 1_000_000).toFixed(1)}m`
}

const CollabButton: React.FC<CollabButtonProps> = ({
  currentTopicId,
  onSelectAgent,
  activeAgentId,
  open,
  onOpenChange
}) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const [agents, setAgents] = useState<SubagentSessionRow[]>([])
  const [board, setBoard] = useState<TeamBoardSnapshot | null>(null)
  /** Panel element: outside-click detection (the custom panel replaces antd's Popover) */
  const panelRef = useRef<HTMLDivElement | null>(null)
  /** Fetch request generation: a slow old request must not overwrite newer requests/pushes */
  const refreshSeqRef = useRef(0)
  /** Time of the latest agents push: a fetch started before it has stale results */
  const lastAgentsPushAtRef = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    if (currentTopicId == null) {
      setAgents([])
      setBoard(null)
      return
    }
    const requestId = ++refreshSeqRef.current
    const startedAt = Date.now()
    const api = harnessApi.harness
    const [agentsResult, boardResult] = await Promise.allSettled([
      api.listAgents(currentTopicId),
      api.listTeamTasks(currentTopicId)
    ])
    if (requestId !== refreshSeqRef.current) return
    if (agentsResult.status === 'fulfilled' && lastAgentsPushAtRef.current <= startedAt) {
      setAgents(agentsResult.value ?? [])
    }
    if (boardResult.status === 'fulfilled') {
      const pulled = boardResult.value ?? null
      // Fetched results also de-dup by revision: a slow request must not roll the board back
      setBoard((prev) => (prev && pulled && pulled.revision < prev.revision ? prev : pulled))
    }
  }, [currentTopicId])

  useEffect(() => {
    void refresh()
    const api = harnessApi.harness
    const unsubscribeAgents = api.onAgentsUpdated((data) => {
      if (data.topicId !== currentTopicId) return
      lastAgentsPushAtRef.current = Date.now()
      setAgents(data.rows ?? [])
    })
    const unsubscribeTeam = api.onTeamUpdated((snapshot) => {
      if (snapshot.topicId !== currentTopicId) return
      // Whole-board snapshots carry a revision: only accept snapshots no older than the current board (guards against IPC reordering)
      setBoard((prev) => (prev && snapshot.revision < prev.revision ? prev : snapshot))
    })
    return () => {
      unsubscribeAgents()
      unsubscribeTeam()
    }
  }, [currentTopicId, refresh])

  // Topic switches also collapse the list, but the state lives in HarnessHeader now (controlled),
  // which resets both this menu and the jobs tray on topic change.

  // Custom panel instead of antd Popover (so it can hug the top bar's right edge): close it when
  // clicking outside, or on Escape — the same affordances the Popover gave us.
  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (panelRef.current?.contains(target) || target.closest('[data-collab-button]')) return
      onOpenChange(false)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onOpenChange(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, onOpenChange])

  const tasks = useMemo(() => board?.tasks ?? [], [board])
  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks])
  /** Running subagents shown in the section header, e.g. "1 running" */
  const runningAgents = useMemo(
    () => agents.filter((agent) => agent.status === 'running').length,
    [agents]
  )
  /** Completed ratio shown in the task section header, e.g. "1/3 done" */
  const completedTasks = useMemo(
    () => tasks.filter((task) => task.status === 'completed').length,
    [tasks]
  )

  // Entry label/summary shown on the top-bar button. The title mirrors "Background jobs" and the
  // summary uses the same running/total pattern, with the task count appended when present.
  const collabEntry = useMemo(() => {
    if (agents.length === 0) {
      return {
        title: t('harness.collab.sectionTasks'),
        summary: t('harness.collab.totalCount', { count: tasks.length })
      }
    }
    const agentSummary =
      runningAgents > 0
        ? t('harness.collab.runningCount', { count: runningAgents })
        : t('harness.collab.totalCount', { count: agents.length })
    const summary =
      tasks.length > 0
        ? `${agentSummary}${t('harness.collab.summarySeparator')}${t('harness.collab.tasksCount', {
            count: tasks.length
          })}`
        : agentSummary
    return { title: t('harness.collab.sectionAgents'), summary }
  }, [agents.length, tasks.length, runningAgents, t])

  const hasAny = agents.length > 0 || tasks.length > 0
  if (!hasAny) return null

  const entryLabel = topBarEntryAriaLabel(collabEntry.title, collabEntry.summary)

  /** Compact relative time for task rows ("just now" / "12 min ago" / "3 h ago" / "2 d ago") */
  const relativeTime = (at: number): string => {
    const diff = Math.max(0, Date.now() - at)
    if (diff < 60_000) return t('harness.collab.timeJustNow')
    if (diff < 3_600_000) {
      return t('harness.collab.timeMinutesAgo', { count: Math.floor(diff / 60_000) })
    }
    if (diff < 86_400_000) {
      return t('harness.collab.timeHoursAgo', { count: Math.floor(diff / 3_600_000) })
    }
    return t('harness.collab.timeDaysAgo', { count: Math.floor(diff / 86_400_000) })
  }

  /** One-line card shell: left content, right status/usage/enter button, everything centred. */
  const rowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    height: 42,
    padding: '0 10px',
    borderRadius: 8,
    fontFamily: 'inherit',
    textAlign: 'left',
    color: 'inherit'
  }
  const labelStyle: React.CSSProperties = {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 12
  }
  const rightStyle: React.CSSProperties = {
    flex: '0 0 auto',
    display: 'flex',
    alignItems: 'center',
    gap: 8
  }
  const sepStyle: React.CSSProperties = {
    margin: '0 5px',
    color: token.colorTextTertiary
  }

  const sectionHeader = (label: string, count: number, right: string): React.ReactNode => (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '10px 6px 6px'
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 600,
            letterSpacing: '0.1em',
            color: token.colorTextTertiary
          }}
        >
          {label}
        </span>
        <span
          style={{
            minWidth: 16,
            height: 16,
            padding: '0 5px',
            borderRadius: 8,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: token.colorFillTertiary,
            border: `1px solid ${token.colorBorderSecondary}`,
            color: token.colorTextSecondary,
            fontSize: 9.5,
            lineHeight: 1,
            fontVariantNumeric: 'tabular-nums'
          }}
        >
          {count}
        </span>
      </span>
      {right ? <span style={{ fontSize: 10, color: token.colorTextTertiary }}>{right}</span> : null}
    </div>
  )

  const chevron = (
    <RiArrowRightSLine size={14} style={{ color: token.colorTextTertiary, flexShrink: 0 }} />
  )

  const listContent = (
    <div data-collab-popover="1" style={{ padding: '0 8px 8px' }}>
      {agents.length > 0 ? (
        <>
          {sectionHeader(
            t('harness.collab.sectionAgents'),
            agents.length,
            runningAgents > 0 ? t('harness.collab.runningSummary', { count: runningAgents }) : ''
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {agents.map((agent) => {
              const meta = agentStatus(t, agent)
              const active = activeAgentId === agent.id
              const { name, brief } = splitAgentLabel(agent)
              return (
                <button
                  key={agent.id}
                  type="button"
                  className="collab-menu-row"
                  data-collab-agent-row={agent.id}
                  data-collab-agent-active={active ? '1' : '0'}
                  data-active={active ? '1' : '0'}
                  title={agent.label}
                  onClick={() => {
                    onOpenChange(false)
                    onSelectAgent?.(agent)
                  }}
                  style={{ ...rowStyle, cursor: onSelectAgent ? 'pointer' : 'default' }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 6,
                      height: 6,
                      flex: '0 0 6px',
                      borderRadius: '50%',
                      background: meta.color
                    }}
                  />
                  <span style={{ ...labelStyle, color: token.colorText }}>
                    {name}
                    {brief ? (
                      <>
                        <span style={sepStyle}>·</span>
                        <span style={{ color: token.colorTextSecondary, fontSize: 11.5 }}>
                          {brief}
                        </span>
                      </>
                    ) : null}
                  </span>
                  <span style={rightStyle}>
                    <span style={{ fontSize: 10.5, color: meta.color, whiteSpace: 'nowrap' }}>
                      {meta.text}
                    </span>
                    {agent.hasUsage ? (
                      <span
                        style={{
                          fontSize: 10,
                          color: token.colorTextTertiary,
                          whiteSpace: 'nowrap',
                          fontVariantNumeric: 'tabular-nums'
                        }}
                      >
                        {t('harness.collab.agentUsage', {
                          tokens: formatTokenCount(agent.totalTokens)
                        })}
                      </span>
                    ) : null}
                    {onSelectAgent ? chevron : null}
                  </span>
                </button>
              )
            })}
          </div>
        </>
      ) : null}

      {agents.length > 0 && tasks.length > 0 ? (
        <div
          aria-hidden="true"
          style={{ height: 1, background: token.colorBorderSecondary, margin: '8px 2px' }}
        />
      ) : null}

      {tasks.length > 0 ? (
        <>
          {sectionHeader(
            t('harness.collab.sectionTasks'),
            tasks.length,
            t('harness.collab.tasksCompletedRatio', {
              completed: completedTasks,
              total: tasks.length
            })
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {tasks.map((task) => {
              const dot = taskDotColor(task)
              const meta = taskStatusMeta(t, task)
              const completed = task.status === 'completed'
              const ownerName = task.ownerName || task.ownerId || ''
              // When the owner is a subagent conversation the row can jump to it (v1: only background continuable sessions)
              const ownerAgent = task.ownerId
                ? agents.find((agent) => agent.id === task.ownerId)
                : undefined
              const blockerSubject = task.blockers
                .map((id) => tasksById.get(id)?.subject ?? id)
                .join(t('common.listSeparator'))
              const blockedText = !task.ready
                ? t('harness.team.blockedBy', { tasks: blockerSubject })
                : ''
              const leftSecondary = blockedText || ownerName
              const rightMeta = task.ownerId
                ? relativeTime(task.updatedAt)
                : t('harness.team.unowned')
              const title = [
                task.subject,
                task.description,
                t('harness.team.owner', {
                  name: ownerName || t('harness.team.unowned')
                }),
                blockedText,
                ownerAgent ? t('harness.collab.taskOpenOwner') : ''
              ]
                .filter(Boolean)
                .join('\n')
              const clickable = Boolean(ownerAgent && onSelectAgent)
              return (
                <div
                  key={task.id}
                  role={clickable ? 'button' : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  className="collab-menu-row"
                  data-collab-task-row={task.id}
                  data-collab-task-status={task.status}
                  title={title}
                  onClick={
                    clickable
                      ? () => {
                          onOpenChange(false)
                          if (ownerAgent) onSelectAgent?.(ownerAgent)
                        }
                      : undefined
                  }
                  onKeyDown={
                    clickable
                      ? (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            onOpenChange(false)
                            if (ownerAgent) onSelectAgent?.(ownerAgent)
                          }
                        }
                      : undefined
                  }
                  style={{ ...rowStyle, cursor: clickable ? 'pointer' : 'default' }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 6,
                      height: 6,
                      flex: '0 0 6px',
                      borderRadius: '50%',
                      background: dot
                    }}
                  />
                  <span
                    style={{
                      ...labelStyle,
                      color: completed ? token.colorTextTertiary : token.colorText,
                      textDecoration: completed ? 'line-through' : undefined
                    }}
                  >
                    {task.subject}
                    {leftSecondary ? (
                      <>
                        <span style={sepStyle}>·</span>
                        <span
                          style={{
                            fontSize: 11,
                            color: blockedText ? '#d4a72c' : token.colorTextSecondary
                          }}
                        >
                          {leftSecondary}
                        </span>
                      </>
                    ) : null}
                  </span>
                  <span style={rightStyle}>
                    <span style={{ fontSize: 10.5, color: meta.color, whiteSpace: 'nowrap' }}>
                      {meta.text}
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        color: token.colorTextTertiary,
                        whiteSpace: 'nowrap',
                        fontVariantNumeric: 'tabular-nums'
                      }}
                    >
                      {rightMeta}
                    </span>
                    {clickable ? chevron : <span style={{ width: 13, flex: '0 0 13px' }} />}
                  </span>
                </div>
              )
            })}
          </div>
        </>
      ) : null}
    </div>
  )

  return (
    <>
      <Button
        type="text"
        size="small"
        disabled={currentTopicId == null}
        className="harness-topbar-entry star-light-host star-light-button"
        data-collab-button="1"
        data-open={open ? '1' : '0'}
        aria-expanded={open}
        aria-label={entryLabel}
        title={entryLabel}
        style={{ padding: 'var(--harness-topbar-entry-padding, 0 10px 0 4px)', flexShrink: 0 }}
        onClick={() => {
          const next = !open
          onOpenChange(next)
          if (next) void refresh()
        }}
      >
        {runningAgents > 0 && <StarLightBorder />}
        <TopBarEntryContent
          open={open}
          icon={<RiTeamLine size={15} style={{ color: token.colorTextSecondary }} />}
          title={collabEntry.title}
          summary={collabEntry.summary}
        />
      </Button>
      {open ? (
        /* Custom panel (replaces the antd Popover) so both top-bar menus can hug the same right
           edge; HarnessHeader owns the open state and closes the jobs tray when this opens. */
        <div
          ref={panelRef}
          data-collab-panel="1"
          className="harness-scrollbar"
          style={{
            position: 'absolute',
            /* Same right inset as the jobs tray: 20px from the conversation's right edge, leaving
               a visible gap next to the conversation scrollbar instead of touching it */
            top: 'calc(100% + 8px)',
            right: 20,
            /* Responsive: shared with the jobs menu (396px compact default, grows with the page
               up to 620px, capped by the conversation width); the height follows the page. */
            width: HARNESS_MENU_WIDTH,
            maxWidth: 'calc(100% - 40px)',
            maxHeight: HARNESS_MENU_MAX_HEIGHT,
            zIndex: 41,
            overflowY: 'auto',
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 10,
            background: token.colorBgElevated,
            boxShadow: token.boxShadowSecondary
          }}
        >
          {listContent}
        </div>
      ) : null}
    </>
  )
}

export default CollabButton
