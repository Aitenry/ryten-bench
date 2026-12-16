import React, { useEffect, useRef, useState } from 'react'
import { theme } from '@renderer/ui'
import { RiArrowRightSLine, RiTerminalBoxLine } from '@remixicon/react'
import dayjs from 'dayjs'
import type { TFunction } from 'i18next'
import { useTranslation } from '@renderer/i18n'
import { useTheme } from '@renderer/hooks/useTheme'

import type { JobOutputView, JobSnapshot } from '../../../../shared/harness/types'
import Spinner from './Spinner'

/**
 * Inline background job tray (below the top bar, no separate window).
 *
 * Style confirmed on 2026-11-26:
 * - Each row has a collapse button on the left and a stop button on the right; stop only shows
 *   while running;
 * - Output expands in place under the job row (single-open: opening one collapses the others),
 *   never in a modal;
 * - Once finished the stop button disappears but its column width is kept, so status/duration do
 *   not shift.
 *
 * 2026-11-29 (user request):
 * - The tray **floats above the conversation** instead of pushing the message area down; it is
 *   positioned by HarnessHeader and owns only its elevated surface (border + shadow);
 * - The "Output" heading and the framed console box are gone: the terminal now bleeds to the card
 *   edges, and the auto-follow hint is a floating "back to bottom" pill that only appears after
 *   the user scrolls up.
 */
interface BackgroundJobsTrayProps {
  jobs: JobSnapshot[]
  onStop: (job: JobSnapshot) => Promise<boolean>
  peekOutput: (jobId: string) => Promise<JobOutputView>
}

/** Output snapshot for one job (cached by job id; reopening shows the cache first, then refreshes) */
interface OutputState {
  text: string
  truncated: boolean
  loading: boolean
}

/** Monospace typeface for commands/output (same set as the tool detail view) */
const MONO_FONT = "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace"

/**
 * Tray sizing (user request 2026-11-29): the floating panel is exactly as tall as **six job
 * rows**, so six commands are visible and anything more scrolls. The expanded terminal is
 * capped to the space left inside that same box (panel height - row header - padding/borders),
 * so opening a job cannot make the panel taller: the output just gets its own scrollbar.
 *
 * The numbers mirror the inline styles below (row height 40, gap 7, panel padding 8, 1px panel
 * border, 1px card border); Tailwind's preflight makes these border-box measurements.
 */
const ROW_HEIGHT = 40
const ROW_GAP = 7
const TRAY_PADDING = 8
const VISIBLE_ROWS = 6
/** 6 rows + 5 gaps + vertical padding + the panel's top/bottom border */
const TRAY_MAX_HEIGHT =
  ROW_HEIGHT * VISIBLE_ROWS + ROW_GAP * (VISIBLE_ROWS - 1) + TRAY_PADDING * 2 + 2
/** Expanded output viewport: panel box - row header - padding - panel border - card border */
const OUTPUT_MAX_HEIGHT = TRAY_MAX_HEIGHT - ROW_HEIGHT - TRAY_PADDING * 2 - 4
/** Truncation note sits below the output and must not push the card past the panel height */
const OUTPUT_NOTE_HEIGHT = 24

/** Whether a job is still alive (while stopping the stop button turns into a spinner and is disabled) */
const isActive = (job: JobSnapshot): boolean =>
  job.status === 'running' || job.status === 'stopping'

/** Status label and semantic color (brighter shades in dark mode, deeper ones in light mode) */
const statusMeta = (
  t: TFunction,
  job: JobSnapshot,
  isDarkMode: boolean
): { text: string; color: string } => {
  switch (job.status) {
    case 'running':
      return {
        text: t('harness.backgroundJobs.running'),
        color: isDarkMode ? '#e0e0e0' : '#525252'
      }
    case 'stopping':
      return {
        text: t('harness.backgroundJobs.stopping'),
        color: isDarkMode ? '#ffc53d' : '#d48806'
      }
    case 'completed':
      return {
        text: t('harness.backgroundJobs.completed'),
        color: isDarkMode ? '#73d13d' : '#389e0d'
      }
    case 'failed':
      return {
        text: t('harness.backgroundJobs.failed'),
        color: isDarkMode ? '#ff7875' : '#cf1322'
      }
    default:
      return {
        text: t('harness.backgroundJobs.killed'),
        color: isDarkMode ? '#9e9e9e' : '#8c8c8c'
      }
  }
}

/**
 * Duration text: sub-second values show "<1s" so a freshly started job doesn't look stuck;
 * minutes/hours use compact forms such as "1m 12s" and "1h 2m".
 */
function formatDuration(ms: number, t: TFunction): string {
  if (!Number.isFinite(ms) || ms < 1000) {
    return t('harness.backgroundJobs.durationUnderSecond')
  }
  const totalSeconds = Math.floor(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return t('harness.backgroundJobs.durationHours', { hours, minutes })
  }
  if (minutes > 0) {
    return t('harness.backgroundJobs.durationMinutes', { minutes, seconds })
  }
  return t('harness.backgroundJobs.durationSeconds', { count: seconds })
}

const BackgroundJobsTray: React.FC<BackgroundJobsTrayProps> = ({ jobs, onStop, peekOutput }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const { effectiveTheme } = useTheme()
  const isDarkMode = effectiveTheme === 'dark'

  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [outputs, setOutputs] = useState<Record<string, OutputState>>({})
  const [following, setFollowing] = useState(true)
  const followRef = useRef(true)
  const outputRef = useRef<HTMLPreElement | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // Tick elapsed time once per second while any job is running (stop the clock when all finish)
  const hasActive = jobs.some(isActive)
  useEffect(() => {
    if (!hasActive) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [hasActive])

  // Running jobs first, then by start time descending — the user sees what is still running first
  const sortedJobs = [...jobs].sort((a, b) => {
    const rank = (job: JobSnapshot): number => (isActive(job) ? 0 : 1)
    const byRank = rank(a) - rank(b)
    return byRank !== 0 ? byRank : b.startedAt - a.startedAt
  })

  const expandedJob = expandedId ? jobs.find((job) => job.id === expandedId) : undefined
  const expandedActive = expandedJob ? isActive(expandedJob) : false
  const expandedExists = expandedJob != null
  const expandedOutput = expandedId ? outputs[expandedId] : undefined

  // Collapse the expanded row automatically when its job is cleaned up (topic deletion / terminal pruning)
  useEffect(() => {
    if (expandedId && !jobs.some((job) => job.id === expandedId)) setExpandedId(null)
  }, [jobs, expandedId])

  // Expanding a row: fetch output immediately; refresh every second while running, once for terminal states
  useEffect(() => {
    if (!expandedId || !expandedExists) return
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const result = await peekOutput(expandedId)
        if (cancelled) return
        setOutputs((prev) => ({
          ...prev,
          [expandedId]: {
            text: result.text,
            truncated: result.truncated,
            loading: false
          }
        }))
      } catch (error) {
        if (cancelled) return
        setOutputs((prev) => ({
          ...prev,
          [expandedId]: {
            text: t('harness.backgroundJobs.outputFailed', {
              reason: error instanceof Error ? error.message : String(error)
            }),
            truncated: false,
            loading: false
          }
        }))
      }
    }
    void load()
    const timer = expandedActive ? setInterval(() => void load(), 1000) : undefined
    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [expandedActive, expandedExists, expandedId, peekOutput, t])

  // Stick to the bottom on output updates; stop following once the user scrolls up (shows "back to bottom")
  useEffect(() => {
    if (!following) return
    const el = outputRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [expandedId, expandedOutput?.text, following])

  const toggleRow = (job: JobSnapshot): void => {
    if (expandedId === job.id) {
      setExpandedId(null)
      return
    }
    setExpandedId(job.id)
    followRef.current = true
    setFollowing(true)
    // Seed a placeholder on first expand to avoid a flash of "no output"
    setOutputs((prev) =>
      prev[job.id] ? prev : { ...prev, [job.id]: { text: '', truncated: false, loading: true } }
    )
  }

  const handleOutputScroll = (event: React.UIEvent<HTMLPreElement>): void => {
    const el = event.currentTarget
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24
    if (atBottom !== followRef.current) {
      followRef.current = atBottom
      setFollowing(atBottom)
    }
  }

  const scrollToBottom = (): void => {
    followRef.current = true
    setFollowing(true)
    const el = outputRef.current
    if (el) el.scrollTop = el.scrollHeight
  }

  return (
    <div
      className="harness-scrollbar"
      data-background-jobs-tray
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: ROW_GAP,
        maxHeight: TRAY_MAX_HEIGHT,
        overflowY: 'auto',
        padding: TRAY_PADDING,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 10,
        background: token.colorBgElevated,
        boxShadow: token.boxShadowSecondary
      }}
    >
      {sortedJobs.map((job) => {
        const expanded = expandedId === job.id
        const active = isActive(job)
        const meta = statusMeta(t, job, isDarkMode)
        const started = dayjs(job.startedAt).format('MM-DD HH:mm:ss')
        const finished = job.finishedAt ? dayjs(job.finishedAt).format('MM-DD HH:mm:ss') : null
        const rowTitle = [
          job.label || job.id,
          `${job.id} · ${t('harness.backgroundJobs.startedAt', { time: started })}`,
          finished ? t('harness.backgroundJobs.finishedAt', { time: finished }) : '',
          job.detail ?? ''
        ]
          .filter(Boolean)
          .join('\n')
        const duration = formatDuration((job.finishedAt ?? now) - job.startedAt, t)
        const output = outputs[job.id]

        return (
          <article
            key={job.id}
            style={{
              /* Never shrink: when the expanded output exceeds the tray height, the column must
                 scroll instead of compressing the other rows (squashed rows push their 40px
                 header out of view, so the row no longer looks vertically centred). */
              flex: '0 0 auto',
              overflow: 'hidden',
              border: `1px solid ${expanded ? token.colorBorder : token.colorBorderSecondary}`,
              borderRadius: 8,
              background: token.colorFillTertiary
            }}
          >
            <div
              role="button"
              tabIndex={0}
              aria-expanded={expanded}
              data-background-job-row={job.id}
              data-background-job-expanded={expanded ? '1' : '0'}
              className="harness-bg-task-head"
              title={rowTitle}
              onClick={() => toggleRow(job)}
              onKeyDown={(event) => {
                // The stop button is an inline child: its own keyboard events must not toggle the row
                if (event.target !== event.currentTarget) return
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  toggleRow(job)
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                height: ROW_HEIGHT,
                padding: '0 8px',
                cursor: 'pointer'
              }}
            >
              {/* Left collapse button: toggles the output of this job */}
              <span
                aria-hidden="true"
                className="harness-bg-chevron"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 24,
                  height: 24,
                  flex: '0 0 24px',
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: 6,
                  background: token.colorFillQuaternary,
                  color: token.colorTextSecondary
                }}
              >
                <RiArrowRightSLine
                  size={13}
                  style={{
                    transform: expanded ? 'rotate(90deg)' : 'none',
                    transition: 'transform 0.18s ease'
                  }}
                />
              </span>

              <RiTerminalBoxLine
                size={15}
                style={{ color: token.colorTextSecondary, flexShrink: 0 }}
              />

              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: token.colorText,
                  fontFamily: MONO_FONT,
                  fontSize: 12
                }}
              >
                {job.label || job.id}
              </span>

              {/* Status: colored dot + small text, so a large color block doesn't steal focus from the command */}
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  flexShrink: 0,
                  color: meta.color,
                  fontSize: 10.5,
                  lineHeight: 1
                }}
              >
                <span
                  className={job.status === 'running' ? 'harness-bg-dot-running' : undefined}
                  style={{
                    width: 5,
                    height: 5,
                    flex: '0 0 5px',
                    borderRadius: '50%',
                    background: meta.color
                  }}
                />
                {meta.text}
              </span>

              <span
                style={{
                  flexShrink: 0,
                  minWidth: 64,
                  textAlign: 'right',
                  color: token.colorTextTertiary,
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums'
                }}
              >
                {duration}
              </span>

              {/* Stop slot is a fixed 26px so columns don't shift when the button disappears */}
              <span
                onClick={(event) => event.stopPropagation()}
                style={{
                  width: 26,
                  height: 26,
                  flex: '0 0 26px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                {active ? (
                  <button
                    type="button"
                    className="harness-bg-stop"
                    data-background-job-stop={job.id}
                    title={t('harness.backgroundJobs.stop')}
                    aria-label={t('harness.backgroundJobs.stop')}
                    disabled={job.status === 'stopping'}
                    onClick={(event) => {
                      // The row itself is the collapse area: stopping must not also expand/collapse it
                      event.stopPropagation()
                      void onStop(job)
                    }}
                  >
                    {job.status === 'stopping' ? (
                      <Spinner size={13} />
                    ) : (
                      <span className="harness-bg-stop-square" />
                    )}
                  </button>
                ) : null}
              </span>
            </div>

            {expanded ? (
              /* No "Output" heading and no framed console: the terminal bleeds to the card edges
                 so the output uses the whole surface (user request 2026-11-29). */
              <div style={{ position: 'relative' }}>
                <pre
                  ref={outputRef}
                  data-background-job-output={job.id}
                  onScroll={handleOutputScroll}
                  className="harness-scrollbar"
                  style={{
                    maxHeight: output?.truncated
                      ? OUTPUT_MAX_HEIGHT - OUTPUT_NOTE_HEIGHT
                      : OUTPUT_MAX_HEIGHT,
                    margin: 0,
                    padding: '8px 12px 10px',
                    overflowY: 'auto',
                    border: 'none',
                    borderRadius: 0,
                    background: 'transparent',
                    color: token.colorText,
                    fontFamily: MONO_FONT,
                    fontSize: 11.5,
                    lineHeight: 1.65,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word'
                  }}
                >
                  {output?.text ||
                    expandedJob?.detail ||
                    (output?.loading
                      ? t('harness.backgroundJobs.loadingOutput')
                      : t('harness.backgroundJobs.noOutput'))}
                </pre>

                {output?.truncated ? (
                  <div
                    style={{
                      padding: '0 12px 8px',
                      color: token.colorTextTertiary,
                      fontSize: 10.5
                    }}
                  >
                    {t('harness.backgroundJobs.outputTruncated')}
                  </div>
                ) : null}

                {active && !following ? (
                  <button
                    type="button"
                    className="harness-bg-follow"
                    onClick={scrollToBottom}
                    style={{
                      position: 'absolute',
                      right: 10,
                      bottom: 8,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      height: 22,
                      padding: '0 9px',
                      border: `1px solid ${token.colorBorderSecondary}`,
                      borderRadius: 11,
                      background: token.colorBgElevated,
                      color: token.colorPrimary,
                      fontSize: 10.5,
                      boxShadow: token.boxShadowTertiary,
                      cursor: 'pointer'
                    }}
                  >
                    {t('harness.backgroundJobs.backToBottom')} ↓
                  </button>
                ) : null}
              </div>
            ) : null}
          </article>
        )
      })}
    </div>
  )
}

export default BackgroundJobsTray
